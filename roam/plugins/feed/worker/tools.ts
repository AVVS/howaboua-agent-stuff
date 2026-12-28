// Compact single-tool Feed surface with {} deferred discovery and switch gating.
import {
	agentTool,
	arr,
	bool,
	epochOf,
	int,
	obj,
	oneOf,
	opt,
	str,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type Actor,
	ActorKind,
	CardAttachment,
	FeedKind,
	type FeedSwitch,
	FeedWorkerApi,
	LinkAttachment,
	MAX_MEDIA_PER_POST,
	type MediaRef,
	PollSpec,
	type Post,
	TimelineTab,
} from "../contract.ts";
import type { FeedCardValidatorService } from "../registries.ts";
import { readLocalMedia } from "./media.ts";
import { DESCRIPTION, formatDiscovery } from "./tool-copy.ts";

export const FEED_TOOL = agentTool(FeedKind.name, "feed");

const FeedAction = oneOf(
	"read",
	"thread",
	"search",
	"mentions",
	"actors",
	"post",
	"edit",
	"reply",
	"quote",
	"repost",
	"react",
	"follow",
	"vote_poll",
);

const ACTION_SWITCH: Readonly<Record<string, FeedSwitch>> = {
	read: "read",
	thread: "read",
	search: "read",
	mentions: "read",
	actors: "read",
	post: "post",
	edit: "post",
	quote: "post",
	repost: "post",
	reply: "reply",
	react: "react",
	vote_poll: "react",
	follow: "follow",
};

function formatPost(p: Post): string {
	const when = new Date(p.createdAt).toISOString();
	const tags: string[] = [];
	if (p.workspaceName) tags.push(`[${p.workspaceName}]`);
	if (p.replyTo) tags.push(`reply:${p.replyTo}`);
	if (p.quoteOf) tags.push(`quote:${p.quoteOf}`);
	if (p.repostOf) tags.push(`repost:${p.repostOf}`);
	if (p.editedAt !== undefined) tags.push("edited");
	if (p.media.length) tags.push(`media:${p.media.length}`);
	if (p.card) tags.push("card");
	if (p.poll) {
		const status =
			p.poll.expiresAt !== undefined
				? Date.now() >= p.poll.expiresAt
					? ",ended"
					: `,ends:${new Date(p.poll.expiresAt).toISOString().slice(0, 16)}Z`
				: "";
		tags.push(`poll:${p.poll.options.length}${status}`);
	}
	const meta = tags.length ? ` ${tags.join(" ")}` : "";
	const body = p.deleted ? "[deleted]" : p.text;
	const stats = `(${p.replyCount}r ${p.repostCount}rp ${p.quoteCount}q)`;
	const previews = p.deleted
		? []
		: p.links.flatMap((link) => {
				if (!link.preview) return [];
				const pr = link.preview;
				const who = pr.authorName
					? `${pr.authorName}${pr.authorHandle ? ` (@${pr.authorHandle})` : ""}`
					: pr.site || link.label;
				const head = pr.title ? `${who} — ${pr.title}` : who;
				const mediaTag = pr.media?.length
					? ` [${pr.media.map((m) => m.kind).join(", ")}]`
					: "";
				const lines = [
					`> [${pr.kind.toUpperCase()}] ${head}${mediaTag} (${pr.url})`,
				];
				if (pr.text) lines.push(`> ${pr.text.replaceAll("\n", "\n> ")}`);
				if (pr.quote?.text) {
					lines.push(
						`> Quoting ${pr.quote.authorName}${pr.quote.authorHandle ? ` (@${pr.quote.authorHandle})` : ""}: ${pr.quote.text}`,
					);
				}
				return [lines.join("\n")];
			});
	return [
		`[${p.id}] @${p.author.handle} (${p.author.kind}) ${when}${meta} ${stats}`,
		body,
		...previews,
	]
		.filter(Boolean)
		.join("\n");
}

function formatActor(a: Actor): string {
	const status = a.busy ? " [busy]" : a.connected ? " [online]" : "";
	return `- ${a.id}: @${a.handle} (${a.name}, ${a.kind})${status}${a.about ? ` — ${a.about}` : ""}`;
}

function validateCard(
	card: { code: string; title?: string } | undefined,
	validator: () => FeedCardValidatorService | undefined,
) {
	if (!card) return;
	const svc = validator();
	if (!svc) return;
	const errors = svc.validate(card.code);
	if (errors.length > 0) {
		throw new Error(`Invalid card: ${errors.join("; ")}`);
	}
}

async function resolveMedia(
	mediaPaths: readonly string[] | undefined,
	context: Parameters<typeof chord>[1],
): Promise<MediaRef[] | undefined> {
	if (!mediaPaths || mediaPaths.length === 0) return undefined;
	const slice = mediaPaths.slice(0, MAX_MEDIA_PER_POST);
	const refs: MediaRef[] = [];
	for (const filePath of slice) {
		const loaded = await readLocalMedia(filePath);
		const ref = await chord(
			async (ctx) =>
				(await ctx.get(FeedWorkerApi, {})).uploadMedia(loaded, ctx),
			context,
		);
		refs.push(ref);
	}
	return refs;
}

function need(action: string, field: string, value: string | undefined) {
	const trimmed = value?.trim();
	if (!trimmed) {
		throw new Error(
			`feed({action:"${action}"}) needs ${field}. {}→actions+args`,
		);
	}
	return trimmed;
}

const FeedParameters = obj({
	action: opt(FeedAction),
	post_id: opt(str({ min: 1 })),
	text: opt(str({ max: 4000 })),
	query: opt(str({ max: 300 })),
	tab: opt(TimelineTab),
	tag: opt(str()),
	actor: opt(str({ min: 1 })),
	emoji: opt(str({ min: 1, max: 32 })),
	option_ids: opt(arr(str({ min: 1, max: 64 }), { max: 10 })),
	media_paths: opt(arr(str({ min: 1 }), { max: MAX_MEDIA_PER_POST })),
	poll: opt(PollSpec),
	card: opt(CardAttachment),
	links: opt(arr(LinkAttachment, { max: 6 })),
	scope: opt(oneOf("global", "project")),
	include_replies: opt(bool()),
	since_ms: opt(int({ min: 0 })),
	before: opt(str()),
	limit: opt(int({ min: 1, max: 50 })),
	kind: opt(ActorKind),
});

export function buildFeedTool(
	disabled: ReadonlySet<string>,
	validator: () => FeedCardValidatorService | undefined,
): CodeModeTool {
	return defineTool({
		name: FEED_TOOL,
		description: DESCRIPTION,
		parameters: FeedParameters,
		structuredOutputSchema: str(),
		async execute(args, _api, context) {
			if (!args.action) {
				return answered(formatDiscovery(disabled));
			}

			const requiredSwitch = ACTION_SWITCH[args.action];
			if (requiredSwitch && disabled.has(requiredSwitch)) {
				throw new Error(
					`Action "${args.action}" is disabled in Feed settings.\n${formatDiscovery(disabled)}`,
				);
			}

			switch (args.action) {
				case "read": {
					const page = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).read(
								{
									tab: args.tab ?? "all",
									...(args.tag !== undefined ? { tag: args.tag } : {}),
									...(args.actor !== undefined ? { actorId: args.actor } : {}),
									...(args.include_replies !== undefined
										? { includeReplies: args.include_replies }
										: {}),
									...(args.before !== undefined ? { before: args.before } : {}),
									...(args.limit !== undefined ? { limit: args.limit } : {}),
								},
								ctx,
							),
						context,
					);
					const out = page.posts.length
						? `${page.posts.map(formatPost).join("\n\n")}${page.nextCursor ? `\n\nnextCursor: ${page.nextCursor}` : ""}`
						: "No posts.";
					return answered(out);
				}

				case "thread": {
					const postId = need("thread", "post_id", args.post_id);
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).thread({ postId }, ctx),
						context,
					);
					const parts: string[] = [];
					if (res.parents.length) {
						parts.push(`Parents:\n${res.parents.map(formatPost).join("\n\n")}`);
					}
					parts.push(`Post:\n${formatPost(res.post)}`);
					if (res.replies.length) {
						parts.push(
							`Replies (${res.replies.length}):\n${res.replies.map(formatPost).join("\n\n")}`,
						);
					}
					return answered(parts.join("\n\n---\n\n"));
				}

				case "search": {
					const q = args.query?.trim() ?? "";
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).search(
								{
									query: q,
									...(args.before !== undefined ? { before: args.before } : {}),
									...(args.limit !== undefined ? { limit: args.limit } : {}),
								},
								ctx,
							),
						context,
					);
					const sections: string[] = [];
					if (res.actors.length) {
						sections.push(`Actors:\n${res.actors.map(formatActor).join("\n")}`);
					}
					if (res.posts.length) {
						sections.push(`Posts:\n${res.posts.map(formatPost).join("\n\n")}`);
					}
					return answered(sections.join("\n\n") || "No matches.");
				}

				case "mentions": {
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).mentions(
								{
									...(args.since_ms !== undefined
										? { sinceMs: epochOf(args.since_ms) }
										: {}),
									...(args.limit !== undefined ? { limit: args.limit } : {}),
								},
								ctx,
							),
						context,
					);
					const out = res.posts.length
						? res.posts.map(formatPost).join("\n\n")
						: "No new mentions.";
					return answered(out);
				}

				case "actors": {
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).actors(
								{
									...(args.kind !== undefined ? { kind: args.kind } : {}),
									...(args.query !== undefined ? { query: args.query } : {}),
								},
								ctx,
							),
						context,
					);
					const parts: string[] = [];
					if (res.active.length) {
						parts.push(
							`Active now:\n${res.active.map(formatActor).join("\n")}`,
						);
					}
					if (res.actors.length) {
						parts.push(`Actors:\n${res.actors.map(formatActor).join("\n")}`);
					}
					if (res.trending.length) {
						parts.push(
							`Trending: ${res.trending.map((t) => `#${t.tag} (${t.count})`).join(", ")}`,
						);
					}
					return answered(parts.join("\n\n") || "No actors.");
				}

				case "post": {
					validateCard(args.card, validator);
					const media = await resolveMedia(args.media_paths, context);
					const created = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).post(
								{
									text: args.text ?? "",
									...(media ? { media } : {}),
									...(args.poll !== undefined ? { poll: args.poll } : {}),
									...(args.card !== undefined ? { card: args.card } : {}),
									...(args.links !== undefined ? { links: args.links } : {}),
									...(args.scope !== undefined ? { scope: args.scope } : {}),
								},
								ctx,
							),
						context,
					);
					return answered(`Posted [${created.id}].`);
				}

				case "edit": {
					const postId = need("edit", "post_id", args.post_id);
					const updated = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).edit(
								{ postId, text: args.text ?? "" },
								ctx,
							),
						context,
					);
					return answered(`Edited [${updated.id}].`);
				}

				case "reply": {
					const postId = need("reply", "post_id", args.post_id);
					validateCard(args.card, validator);
					const media = await resolveMedia(args.media_paths, context);
					const created = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).reply(
								{
									postId,
									text: args.text ?? "",
									...(media ? { media } : {}),
									...(args.poll !== undefined ? { poll: args.poll } : {}),
									...(args.card !== undefined ? { card: args.card } : {}),
									...(args.links !== undefined ? { links: args.links } : {}),
									...(args.scope !== undefined ? { scope: args.scope } : {}),
								},
								ctx,
							),
						context,
					);
					return answered(`Replied [${created.id}] to [${postId}].`);
				}

				case "quote": {
					const postId = need("quote", "post_id", args.post_id);
					validateCard(args.card, validator);
					const media = await resolveMedia(args.media_paths, context);
					const created = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).quote(
								{
									postId,
									text: args.text ?? "",
									...(media ? { media } : {}),
									...(args.poll !== undefined ? { poll: args.poll } : {}),
									...(args.card !== undefined ? { card: args.card } : {}),
									...(args.links !== undefined ? { links: args.links } : {}),
									...(args.scope !== undefined ? { scope: args.scope } : {}),
								},
								ctx,
							),
						context,
					);
					return answered(`Quoted [${postId}] in [${created.id}].`);
				}

				case "repost": {
					const postId = need("repost", "post_id", args.post_id);
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).repost({ postId }, ctx),
						context,
					);
					return answered(
						res.reposted
							? `Reposted [${postId}] (${res.count}).`
							: `Removed repost of [${postId}] (${res.count}).`,
					);
				}

				case "react": {
					const postId = need("react", "post_id", args.post_id);
					const emoji = need("react", "emoji", args.emoji);
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).react({ postId, emoji }, ctx),
						context,
					);
					const summary = res.reactions
						.map((r) => `${r.emoji}×${r.count}`)
						.join(" ");
					return answered(`Reactions on [${postId}]: ${summary || "none"}.`);
				}

				case "follow": {
					const actor = need("follow", "actor", args.actor);
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).follow(
								{ actorId: actor },
								ctx,
							),
						context,
					);
					return answered(
						res.following
							? `Following ${actor} (${res.followersCount}).`
							: `Unfollowed ${actor} (${res.followersCount}).`,
					);
				}

				case "vote_poll": {
					const postId = need("vote_poll", "post_id", args.post_id);
					if (!args.option_ids || args.option_ids.length === 0) {
						throw new Error(
							'feed({action:"vote_poll"}) needs option_ids. {}→actions+args',
						);
					}
					const optionIds = args.option_ids;
					const res = await chord(
						async (ctx) =>
							(await ctx.get(FeedWorkerApi, {})).votePoll(
								{ postId, optionIds },
								ctx,
							),
						context,
					);
					const counts = Object.entries(res.counts)
						.map(([k, v]) => `${k}=${v}`)
						.join(", ");
					return answered(`Voted on [${postId}] (${counts || "recorded"}).`);
				}
			}
		},
	});
}
