// Worker tool definitions for Roam Feed, mapped to FeedKind switches.
import {
	agentTool,
	arr,
	bool,
	described,
	epochOf,
	int,
	obj,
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
import {
	ACTORS,
	FOLLOW,
	MENTIONS,
	POST,
	QUOTE,
	REACT,
	READ,
	REPLY,
	REPOST,
	SEARCH,
	THREAD,
	VOTE_POLL,
} from "./tool-copy.ts";

const toolName = (short: string) => agentTool(FeedKind.name, short);
export const FEED_READ_TOOL = toolName("feed_read");

function formatPost(p: Post): string {
	const when = new Date(p.createdAt).toISOString();
	const tags: string[] = [];
	if (p.workspaceName) tags.push(`[${p.workspaceName}]`);
	if (p.replyTo) tags.push(`reply:${p.replyTo}`);
	if (p.quoteOf) tags.push(`quote:${p.quoteOf}`);
	if (p.repostOf) tags.push(`repost:${p.repostOf}`);
	if (p.media.length) tags.push(`media:${p.media.length}`);
	if (p.card) tags.push("card");
	if (p.poll) tags.push(`poll:${p.poll.options.length}`);
	const meta = tags.length ? ` ${tags.join(" ")}` : "";
	const body = p.deleted ? "[deleted]" : p.text;
	const stats = `(${p.replyCount}r ${p.repostCount}rp ${p.quoteCount}q)`;
	return `[${p.id}] @${p.author.handle} (${p.author.kind}) ${when}${meta} ${stats}\n${body}`;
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
	if (!mediaPaths?.length) return undefined;
	const files = await Promise.all(
		mediaPaths.slice(0, MAX_MEDIA_PER_POST).map((p) => readLocalMedia(p)),
	);
	return chord(async (ctx) => {
		const api = await ctx.get(FeedWorkerApi, {});
		const uploaded: MediaRef[] = [];
		for (const file of files) {
			uploaded.push(await api.uploadMedia(file, ctx));
		}
		return uploaded;
	}, context);
}

export function buildFeedTools(
	cardValidator: () => FeedCardValidatorService | undefined,
): { switch: FeedSwitch; tool: CodeModeTool }[] {
	const readTool = defineTool({
		name: toolName("feed_read"),
		description: READ,
		parameters: obj({
			tab: opt(TimelineTab),
			tag: opt(str()),
			actor_id: opt(str()),
			include_replies: opt(bool()),
			before: opt(str()),
			limit: opt(int({ min: 1, max: 50 })),
		}),
		structuredOutputSchema: str(),
		replay: "safe",
		async execute(args, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).read(
						{
							...(args.tab ? { tab: args.tab } : {}),
							...(args.tag ? { tag: args.tag } : {}),
							...(args.actor_id ? { actorId: args.actor_id } : {}),
							...(args.include_replies !== undefined
								? { includeReplies: args.include_replies }
								: {}),
							...(args.before ? { before: args.before } : {}),
							...(args.limit ? { limit: args.limit } : {}),
						},
						ctx,
					),
				context,
			);
			const text = res.posts.length
				? `${res.posts.map(formatPost).join("\n\n")}${res.nextCursor ? `\n\nnextCursor: ${res.nextCursor}` : ""}`
				: "No posts found.";
			return answered(text);
		},
	});

	const threadTool = defineTool({
		name: toolName("feed_thread"),
		description: THREAD,
		parameters: obj({ post_id: str({ min: 1 }) }),
		structuredOutputSchema: str(),
		replay: "safe",
		async execute({ post_id }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).thread({ postId: post_id }, ctx),
				context,
			);
			const sections: string[] = [];
			if (res.parents.length) {
				sections.push(
					`## Parents\n${res.parents.map(formatPost).join("\n\n")}`,
				);
			}
			sections.push(`## Post\n${formatPost(res.post)}`);
			if (res.replies.length) {
				sections.push(
					`## Replies\n${res.replies.map(formatPost).join("\n\n")}`,
				);
			}
			return answered(sections.join("\n\n"));
		},
	});

	const searchTool = defineTool({
		name: toolName("feed_search"),
		description: SEARCH,
		parameters: obj({
			query: str({ max: 300 }),
			limit: opt(int({ min: 1, max: 50 })),
		}),
		structuredOutputSchema: str(),
		replay: "safe",
		async execute({ query, limit }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).search(
						{ query, ...(limit ? { limit } : {}) },
						ctx,
					),
				context,
			);
			const parts: string[] = [];
			if (res.actors.length) {
				parts.push(`## Actors\n${res.actors.map(formatActor).join("\n")}`);
			}
			if (res.posts.length) {
				parts.push(`## Posts\n${res.posts.map(formatPost).join("\n\n")}`);
			}
			return answered(parts.join("\n\n") || "No matches.");
		},
	});

	const mentionsTool = defineTool({
		name: toolName("feed_mentions"),
		description: MENTIONS,
		parameters: obj({
			since_ms: opt(int({ min: 0 })),
			limit: opt(int({ min: 1, max: 50 })),
		}),
		structuredOutputSchema: str(),
		replay: "safe",
		async execute({ since_ms, limit }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).mentions(
						{
							...(since_ms !== undefined ? { sinceMs: epochOf(since_ms) } : {}),
							...(limit ? { limit } : {}),
						},
						ctx,
					),
				context,
			);
			return answered(
				res.posts.length
					? res.posts.map(formatPost).join("\n\n")
					: "No new mentions.",
			);
		},
	});

	const actorsTool = defineTool({
		name: toolName("feed_actors"),
		description: ACTORS,
		parameters: obj({
			kind: opt(ActorKind),
			query: opt(str({ max: 200 })),
		}),
		structuredOutputSchema: str(),
		replay: "safe",
		async execute({ kind, query }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).actors(
						{ ...(kind ? { kind } : {}), ...(query ? { query } : {}) },
						ctx,
					),
				context,
			);
			const parts: string[] = [];
			if (res.actors.length) {
				parts.push(`## Actors\n${res.actors.map(formatActor).join("\n")}`);
			}
			if (res.trending.length) {
				parts.push(
					`## Trending\n${res.trending.map((t) => `#${t.tag} (${t.count})`).join(", ")}`,
				);
			}
			return answered(parts.join("\n\n") || "No actors found.");
		},
	});

	const attachParams = {
		text: described(
			str({ max: 4_000 }),
			"Post text. Supports @handle and #tag.",
		),
		media_paths: opt(
			described(
				arr(str({ min: 1 }), { max: MAX_MEDIA_PER_POST }),
				"Local image/video/audio file paths to attach.",
			),
		),
		card: opt(described(CardAttachment, "Optional OpenUI card attachment.")),
		poll: opt(described(PollSpec, "Optional poll attachment.")),
		links: opt(described(arr(LinkAttachment, { max: 8 }), "Optional links.")),
		request_id: opt(str({ max: 128 })),
	};

	const postTool = defineTool({
		name: toolName("feed_post"),
		description: POST,
		parameters: obj(attachParams),
		structuredOutputSchema: str(),
		async execute(args, _api, context) {
			validateCard(args.card, cardValidator);
			const media = await resolveMedia(args.media_paths, context);
			const post = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).post(
						{
							text: args.text,
							...(media ? { media } : {}),
							...(args.card ? { card: args.card } : {}),
							...(args.poll ? { poll: args.poll } : {}),
							...(args.links ? { links: args.links } : {}),
							...(args.request_id ? { requestId: args.request_id } : {}),
						},
						ctx,
					),
				context,
			);
			return answered(`Posted ${post.id}`);
		},
	});

	const replyTool = defineTool({
		name: toolName("feed_reply"),
		description: REPLY,
		parameters: obj({ post_id: str({ min: 1 }), ...attachParams }),
		structuredOutputSchema: str(),
		async execute(args, _api, context) {
			validateCard(args.card, cardValidator);
			const media = await resolveMedia(args.media_paths, context);
			const post = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).reply(
						{
							postId: args.post_id,
							text: args.text,
							...(media ? { media } : {}),
							...(args.card ? { card: args.card } : {}),
							...(args.poll ? { poll: args.poll } : {}),
							...(args.links ? { links: args.links } : {}),
							...(args.request_id ? { requestId: args.request_id } : {}),
						},
						ctx,
					),
				context,
			);
			return answered(`Replied ${post.id} to ${args.post_id}`);
		},
	});

	const quoteTool = defineTool({
		name: toolName("feed_quote"),
		description: QUOTE,
		parameters: obj({ post_id: str({ min: 1 }), ...attachParams }),
		structuredOutputSchema: str(),
		async execute(args, _api, context) {
			validateCard(args.card, cardValidator);
			const media = await resolveMedia(args.media_paths, context);
			const post = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).quote(
						{
							postId: args.post_id,
							text: args.text,
							...(media ? { media } : {}),
							...(args.card ? { card: args.card } : {}),
							...(args.poll ? { poll: args.poll } : {}),
							...(args.links ? { links: args.links } : {}),
							...(args.request_id ? { requestId: args.request_id } : {}),
						},
						ctx,
					),
				context,
			);
			return answered(`Quoted ${args.post_id} as ${post.id}`);
		},
	});

	const repostTool = defineTool({
		name: toolName("feed_repost"),
		description: REPOST,
		parameters: obj({ post_id: str({ min: 1 }) }),
		structuredOutputSchema: str(),
		async execute({ post_id }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).repost({ postId: post_id }, ctx),
				context,
			);
			return answered(
				res.reposted
					? `Reposted ${post_id} (${res.count} total)`
					: `Removed repost of ${post_id} (${res.count} total)`,
			);
		},
	});

	const reactTool = defineTool({
		name: toolName("feed_react"),
		description: REACT,
		parameters: obj({
			post_id: str({ min: 1 }),
			emoji: str({ min: 1, max: 32 }),
		}),
		structuredOutputSchema: str(),
		async execute({ post_id, emoji }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).react(
						{ postId: post_id, emoji },
						ctx,
					),
				context,
			);
			const summary = res.reactions
				.map((r) => `${r.emoji} ${r.count}`)
				.join(" ");
			return answered(summary || "Reaction removed.");
		},
	});

	const followTool = defineTool({
		name: toolName("feed_follow"),
		description: FOLLOW,
		parameters: obj({
			actor: described(str({ min: 1 }), "Actor id or @handle."),
		}),
		structuredOutputSchema: str(),
		async execute({ actor }, _api, context) {
			const res = await chord(async (ctx) => {
				const api = await ctx.get(FeedWorkerApi, {});
				let targetId = actor.trim();
				if (targetId.startsWith("@") || !targetId.includes(":")) {
					const handle = targetId.replace(/^@/, "").toLowerCase();
					const list = await api.actors({}, ctx);
					const found = list.actors.find(
						(a) => a.handle.toLowerCase() === handle,
					);
					if (!found) throw new Error(`Actor not found: ${actor}`);
					targetId = found.id;
				}
				const followed = await api.follow({ actorId: targetId }, ctx);
				return { targetId, ...followed };
			}, context);
			return answered(
				res.following
					? `Following ${res.targetId} (${res.followersCount} followers)`
					: `Unfollowed ${res.targetId} (${res.followersCount} followers)`,
			);
		},
	});

	const votePollTool = defineTool({
		name: toolName("feed_vote_poll"),
		description: VOTE_POLL,
		parameters: obj({
			post_id: str({ min: 1 }),
			option_ids: arr(str({ min: 1, max: 64 }), { max: 10 }),
		}),
		structuredOutputSchema: str(),
		async execute({ post_id, option_ids }, _api, context) {
			const res = await chord(
				async (ctx) =>
					(await ctx.get(FeedWorkerApi, {})).votePoll(
						{ postId: post_id, optionIds: option_ids },
						ctx,
					),
				context,
			);
			return answered(`Voted: ${res.mine.join(", ")}`);
		},
	});

	return [
		{ switch: "read", tool: readTool as unknown as CodeModeTool },
		{ switch: "read", tool: threadTool as unknown as CodeModeTool },
		{ switch: "read", tool: searchTool as unknown as CodeModeTool },
		{ switch: "read", tool: mentionsTool as unknown as CodeModeTool },
		{ switch: "read", tool: actorsTool as unknown as CodeModeTool },
		{ switch: "post", tool: postTool as unknown as CodeModeTool },
		{ switch: "post", tool: quoteTool as unknown as CodeModeTool },
		{ switch: "post", tool: repostTool as unknown as CodeModeTool },
		{ switch: "reply", tool: replyTool as unknown as CodeModeTool },
		{ switch: "react", tool: reactTool as unknown as CodeModeTool },
		{ switch: "react", tool: votePollTool as unknown as CodeModeTool },
		{ switch: "follow", tool: followTool as unknown as CodeModeTool },
	];
}
