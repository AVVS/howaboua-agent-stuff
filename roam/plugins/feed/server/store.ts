// Thin FeedServiceHost coordinator wiring SQLite tables, listeners, actors, queries, mutations, and bridge.
import {
	int,
	invalid,
	PI_WORKSPACE,
	ThingsList,
	until,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
	makeThing,
	People,
	ServerRuntime,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { DEFAULT_GUARDRAILS, FeedKind } from "../contract.ts";
import { feedPlugin, type RoamContext, type RoamFacetHost } from "../plugin.ts";
import type {
	ExternalActor,
	FeedActorProvider,
	FeedCardValidatorService,
} from "../registries.ts";
import {
	allKnownActors,
	computeTrending,
	countUnread,
	syncInstallationPeople,
	updateProfile,
	upsertPerson,
} from "./actors.ts";
import { createFeedBridge } from "./bridge.ts";
import { type GuardrailHolder } from "./kind.ts";
import {
	cleanupRemovedSession,
	composePost,
	deletePost,
	editPost,
	toggleBookmark,
	toggleFollow,
	toggleMute,
	toggleReact,
	toggleRepost,
	uploadMedia,
	votePoll,
} from "./mutations.ts";
import {
	markNotificationsRead,
	queryBookmarks,
	queryMedia,
	queryMentions,
	queryMutes,
	queryNotifications,
	querySearch,
	queryThread,
	queryTimeline,
} from "./queries.ts";
import {
	cancelScheduledPost,
	flushDueScheduledPosts,
	listScheduledPosts,
	schedulePost,
} from "./scheduled.ts";
import { spawnSessionFromPost } from "./session-spawn.ts";
import { unfurlLink } from "./unfurl.ts";
import {
	BookmarksTable,
	FollowsTable,
	MediaTable,
	MutesTable,
	NotificationsTable,
	PersonProfilesTable,
	PollVotesTable,
	PostEditsTable,
	PostsTable,
	ReactionsTable,
	RequestDedupeTable,
	ScheduledPostsTable,
} from "./tables.ts";
import {
	ACTOR_CACHE_MS,
	type FeedService,
	personActorId,
	sessionActorId,
	type StoreEnv,
} from "./types.ts";
import { WakeDispatcher } from "./wake.ts";

export const FeedServiceHost = feedPlugin.local("service-host", {
	version: 1,
	params: {},
	members: { revision: int() },
});

export function serveFeedService(
	host: RoamFacetHost,
	deps: {
		actorProviders: () => readonly FeedActorProvider[];
		cardValidator: () => FeedCardValidatorService | undefined;
		guardrails: GuardrailHolder;
		onReady: (service: FeedService) => void;
	},
) {
	host.serve(FeedServiceHost, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const tables = {
			posts: self.table(PostsTable),
			reactions: self.table(ReactionsTable),
			follows: self.table(FollowsTable),
			bookmarks: self.table(BookmarksTable),
			mutes: self.table(MutesTable),
			notifs: self.table(NotificationsTable),
			profiles: self.table(PersonProfilesTable),
			votes: self.table(PollVotesTable),
			media: self.table(MediaTable),
			dedupe: self.table(RequestDedupeTable),
			scheduled: self.table(ScheduledPostsTable),
			edits: self.table(PostEditsTable),
		};

		const revisionListeners = new Set<(rev: number) => void>();
		const unreadListeners = new Set<
			(personId: string, count: number) => void
		>();
		let revision = 0;
		const revisionW = self.writable(revision);
		const revisionOut = self.derive([revisionW], ([v]) => v);
		let liveCtx: RoamContext | undefined;
		let externalCache: { at: number; items: ExternalActor[] } = {
			at: 0,
			items: [],
		};

		const waker = new WakeDispatcher(deps.actorProviders, deps.guardrails);

		const bumpRevision = () => {
			revision += 1;
			revisionW.set(revision);
			for (const fn of revisionListeners) fn(revision);
		};

		const loadExternalActors = async (
			ctx: RoamContext,
			force = false,
		): Promise<ExternalActor[]> => {
			const now = Date.now();
			if (!force && now - externalCache.at < ACTOR_CACHE_MS) {
				return externalCache.items;
			}
			const lists = await Promise.all(
				deps.actorProviders().map((p) => p.list(ctx).catch(() => [])),
			);
			const byId = new Map<string, ExternalActor>();
			for (const actor of lists.flat()) {
				const prev = byId.get(actor.id);
				if (!prev) {
					byId.set(actor.id, actor);
					continue;
				}
				const activeJob = prev.activeJob || actor.activeJob;
				const busy = Boolean(prev.busy || actor.busy);
				const connected = prev.connected ?? actor.connected;
				const acceptsAuto = Boolean(prev.acceptsAuto || actor.acceptsAuto);
				byId.set(actor.id, {
					...actor,
					...prev,
					handle: prev.handle || actor.handle,
					name: prev.name || actor.name,
					about: prev.about || actor.about,
					face: prev.face || actor.face,
					busy,
					acceptsAuto,
					...(activeJob ? { activeJob } : {}),
					...(connected !== undefined ? { connected } : {}),
				});
			}
			const items = [...byId.values()];
			externalCache = { at: now, items };
			return items;
		};

		const env: StoreEnv = {
			tables,
			runtime: () => runtime.value,
			tx: (fn, ctx) => self.tx(fn, ctx),
			bumpRevision,
			emitUnread: async (personId, ctx) => {
				const count = await countUnread(env, personId, ctx);
				for (const fn of unreadListeners) fn(personId, count);
			},
			loadExternalActors,
			cardValidator: deps.cardValidator,
			waker,
			getLiveCtx: () => liveCtx,
		};

		self.onLive(async (ctx) => {
			liveCtx = ctx;
			try {
				await runtime.value.host.root(async (root) => {
					const people = await root.get(People, {});
					const owner = await people.owner({}, root);
					if (owner) {
						await upsertPerson(env, owner.person, owner.name, ctx);
					}
					const extActors = await loadExternalActors(ctx, true);
					await syncInstallationPeople(
						env,
						new Set(extActors.flatMap((a) => (a.person ? [a.person] : []))),
						ctx,
					);
					const list = await root.get(ThingsList, {
						workspace: PI_WORKSPACE,
						kind: FeedKind.name,
						from: "",
					});
					const listed = await list.list.watch(root);
					let rootRow:
						| {
								thing: (typeof listed.value.rows)[number]["thing"];
								from: (typeof listed.value.rows)[number]["from"];
						  }
						| undefined;
					try {
						rootRow = listed.value.rows[0];
					} finally {
						await listed.stop();
					}
					if (!rootRow) {
						try {
							const things = await root.get(Things, {});
							const made = await makeThing(
								things,
								FeedKind,
								{
									workspace: PI_WORKSPACE,
									name: "Feed",
									input: { disabled: [], ...DEFAULT_GUARDRAILS },
									by: { kind: "plugin", plugin: feedPlugin.name },
									key: "pi-feed",
								},
								root,
							);
							rootRow = { thing: made.thing, from: PI_WORKSPACE };
						} catch {
							// Ignore if already created concurrently or unavailable.
						}
					}
					if (rootRow) {
						const held = await root.get(FeedKind.contract, {
							workspace: rootRow.from ?? PI_WORKSPACE,
							thing: rootRow.thing,
						});
						const [depth, cooldown, paused] = await Promise.all([
							held.maxBotChainDepth
								? until(held.maxBotChainDepth, (v) => v !== undefined, root)
								: undefined,
							held.botCooldownSeconds
								? until(held.botCooldownSeconds, (v) => v !== undefined, root)
								: undefined,
							held.pauseBotAuto
								? until(held.pauseBotAuto, (v) => v !== undefined, root)
								: undefined,
						]);
						deps.guardrails.set({
							maxBotChainDepth: depth ?? deps.guardrails.get().maxBotChainDepth,
							botCooldownSeconds:
								cooldown ?? deps.guardrails.get().botCooldownSeconds,
							pauseBotAuto: paused ?? deps.guardrails.get().pauseBotAuto,
						});
					}
				}, ctx);
			} catch {
				// Best-effort owner seeding & guardrail preload.
			}
			let flushingScheduled = false;
			const runScheduledFlush = () => {
				if (flushingScheduled || ctx.abortSignal?.aborted) return;
				flushingScheduled = true;
				void flushDueScheduledPosts(env, ctx)
					.catch(() => {})
					.finally(() => {
						flushingScheduled = false;
					});
			};
			runScheduledFlush();
			const scheduleTimer = setInterval(runScheduledFlush, 15_000);
			scheduleTimer.unref();
			try {
				await untilAborted(ctx);
			} finally {
				clearInterval(scheduleTimer);
				await waker.close();
				revisionListeners.clear();
				unreadListeners.clear();
			}
		});

		const service: FeedService = {
			getRevision: () => revision,
			invalidateActors: () => {
				externalCache = { at: 0, items: [] };
				bumpRevision();
			},
			subscribeRevision: (fn) => {
				revisionListeners.add(fn);
				return () => revisionListeners.delete(fn);
			},
			getUnread: (personId, ctx) => countUnread(env, personId, ctx),
			subscribeUnread: (personId, fn) => {
				const wrapper = (pid: string, count: number) => {
					if (pid === personId) fn(count);
				};
				unreadListeners.add(wrapper);
				return () => unreadListeners.delete(wrapper);
			},
			upsertPerson: (person, name, ctx) => upsertPerson(env, person, name, ctx),
			timeline: (caller, viewerId, args, ctx) =>
				queryTimeline(env, caller, viewerId, args, ctx),
			thread: (caller, viewerId, postId, ctx) =>
				queryThread(env, caller, viewerId, postId, ctx),
			search: (caller, viewerId, args, ctx) =>
				querySearch(env, caller, viewerId, args, ctx),
			mentions: (caller, viewerId, args, ctx) =>
				queryMentions(env, caller, viewerId, args, ctx),
			notifications: (personId, args, ctx) =>
				queryNotifications(env, personId, args, ctx),
			markNotificationsRead: (personId, upTo, ctx) =>
				markNotificationsRead(env, personId, upTo, ctx),
			bookmarks: (caller, viewerId, args, ctx) =>
				queryBookmarks(env, caller, viewerId, args, ctx),
			actors: async (viewerId, args, ctx) => {
				const [all, trending] = await Promise.all([
					allKnownActors(env, viewerId, ctx, true),
					computeTrending(env, ctx),
				]);
				const q = args.query?.trim().toLowerCase();
				const filtered = all.filter((a) => {
					if (args.kind && a.kind !== args.kind) return false;
					if (!q) return true;
					return (
						a.handle.toLowerCase().includes(q) ||
						a.name.toLowerCase().includes(q) ||
						a.about.toLowerCase().includes(q)
					);
				});
				return {
					actors: filtered,
					active: all.filter((a) => a.busy || a.connected),
					trending,
				};
			},
			profile: async (_caller, viewerId, actorId, ctx) => {
				const all = await allKnownActors(env, viewerId, ctx);
				const actor = all.find((a) => a.id === actorId);
				if (!actor) throw invalid("args", "Actor not found");
				return { actor, pinnedPost: null };
			},
			updateProfile: (person, name, args, ctx) =>
				updateProfile(env, person, name, args, ctx),
			compose: (caller, author, input, meta, ctx) =>
				composePost(env, caller, author, input, meta, ctx),
			editPost: (caller, author, postId, text, ctx) =>
				editPost(env, caller, author, postId, text, ctx),
			repost: (caller, author, postId, ctx) =>
				toggleRepost(env, caller, author, postId, ctx),
			deletePost: (caller, actorId, postId, ctx) =>
				deletePost(env, caller, actorId, postId, ctx),
			toggleReact: (caller, author, postId, emoji, ctx) =>
				toggleReact(env, caller, author, postId, emoji, ctx),
			toggleBookmark: (caller, actorId, postId, ctx) =>
				toggleBookmark(env, caller, actorId, postId, ctx),
			toggleFollow: (follower, actorId, ctx) =>
				toggleFollow(env, follower, actorId, ctx),
			toggleMute: (actorId, targetKind, targetId, ctx) =>
				toggleMute(env, actorId, targetKind, targetId, ctx),
			mutes: (actorId, ctx) => queryMutes(env, actorId, ctx),
			votePoll: (caller, actorId, postId, optionIds, ctx) =>
				votePoll(env, caller, actorId, postId, optionIds, ctx),
			uploadMedia: (uploaderId, input, ctx) =>
				uploadMedia(env, uploaderId, input, ctx),
			getMedia: (caller, viewerId, id, ctx) =>
				queryMedia(env, caller, viewerId, id, ctx),
			unfurl: (uploaderId, url, ctx) => unfurlLink(env, uploaderId, url, ctx),
			schedulePost: (caller, author, args, ctx) =>
				schedulePost(env, caller, author, args, ctx),
			scheduledPosts: (authorId, ctx) => listScheduledPosts(env, authorId, ctx),
			cancelScheduled: (authorId, id, ctx) =>
				cancelScheduledPost(env, authorId, id, ctx),
			startSession: async (person, personName, args, ctx) => {
				const full = await queryThread(
					env,
					{ kind: "person", person, name: personName },
					personActorId(person),
					args.postId,
					ctx,
				);
				return spawnSessionFromPost(
					{
						person,
						personName,
						post: full.post,
						parents: full.parents,
						replies: full.replies,
						...(args.workspace ? { workspace: args.workspace } : {}),
						...(args.targetSession
							? { targetSession: args.targetSession }
							: {}),
						...(args.prompt ? { prompt: args.prompt } : {}),
					},
					runtime.value,
					ctx,
				);
			},
			onSessionRemoved: (session, ctx) =>
				cleanupRemovedSession(env, session, ctx),
			asBridge: () => createFeedBridge(service, loadExternalActors),
		};

		deps.onReady(service);
		return { revision: revisionOut };
	});
}

export { type FeedService, personActorId, sessionActorId };
