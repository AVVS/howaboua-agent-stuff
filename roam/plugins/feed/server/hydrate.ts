// Hydrates raw SQLite post rows into API Post and PostSummary objects.
import { and, eq, query } from "@earendil-works/pi-roam/v1";
import type {
	Actor,
	CardAttachment,
	LinkAttachment,
	MediaRef,
	PollSpec,
	Post,
	PostSummary,
	ReactionSummary,
} from "../contract.ts";
import type { RoamContext } from "../plugin.ts";
import type { AccessChecker } from "./access.ts";
import { PollVotesTable, PostsTable, ReactionsTable } from "./tables.ts";
import {
	optEntry,
	optSession,
	optStr,
	optWs,
	type PostRow,
	safeJson,
	type StoreEnv,
} from "./types.ts";

function rowToSummary(
	row: PostRow,
	workspaceName: string | undefined,
): PostSummary {
	const author = safeJson<Actor>(row.authorJson, {
		id: row.authorId,
		kind: row.authorKind as Actor["kind"],
		handle: row.authorId,
		name: row.authorId,
		about: "",
		face: "",
	});
	return {
		id: row.id,
		createdAt: row.createdAt,
		workspace: optWs(row.workspace),
		...(workspaceName ? { workspaceName } : {}),
		sourceSession: optSession(row.sourceSession),
		sourceEntry: optEntry(row.sourceEntry),
		author,
		text: row.deleted ? "" : row.text,
		media: row.deleted ? [] : safeJson<MediaRef[]>(row.mediaJson, []),
		card: row.deleted
			? null
			: safeJson<CardAttachment | null>(row.cardJson, null),
		poll: row.deleted ? null : safeJson<PollSpec | null>(row.pollJson, null),
		links: row.deleted ? [] : safeJson<LinkAttachment[]>(row.linksJson, []),
		deleted: row.deleted,
	};
}

export async function hydratePosts(
	env: StoreEnv,
	rows: readonly PostRow[],
	viewerId: string,
	access: AccessChecker,
	ctx: RoamContext,
): Promise<Post[]> {
	if (rows.length === 0) return [];
	const refIds = new Set<string>();
	for (const r of rows) {
		if (r.quoteOf) refIds.add(r.quoteOf);
		if (r.repostOf) refIds.add(r.repostOf);
	}

	const hydrated = await env.tx(async (tx) => {
		const refRows = new Map<string, PostRow>();
		for (const id of refIds) {
			const found = await tx.get(env.tables.posts, { id });
			if (found) refRows.set(id, found as PostRow);
		}

		const replyCounts = new Map<string, number>();
		const repostCounts = new Map<string, number>();
		const quoteCounts = new Map<string, number>();
		const reactionsMap = new Map<
			string,
			Map<string, { count: number; mine: boolean }>
		>();
		const pollCountsMap = new Map<string, Record<string, number>>();
		const myVotesMap = new Map<string, string[]>();
		const bookmarkedSet = new Set<string>();
		const repostedSet = new Set<string>();

		for (const row of rows) {
			const postId = row.id;
			const [replies, reacts, votes, bmark, reposts, quotes] =
				await Promise.all([
					tx.page(
						env.tables.posts,
						query(PostsTable)
							.where((r) => and(eq(r.replyTo, postId), eq(r.deleted, false)))
							.orderBy((r) => r.createdAt, "asc"),
						500,
					),
					tx.page(
						env.tables.reactions,
						query(ReactionsTable)
							.where((r) => eq(r.postId, postId))
							.orderBy((r) => r.key, "asc"),
						500,
					),
					tx.page(
						env.tables.votes,
						query(PollVotesTable)
							.where((r) => eq(r.postId, postId))
							.orderBy((r) => r.key, "asc"),
						1_000,
					),
					tx.get(env.tables.bookmarks, { key: `${viewerId}:${postId}` }),
					tx.page(
						env.tables.posts,
						query(PostsTable)
							.where((r) => and(eq(r.repostOf, postId), eq(r.deleted, false)))
							.orderBy((r) => r.createdAt, "desc"),
						200,
					),
					tx.page(
						env.tables.posts,
						query(PostsTable)
							.where((r) => and(eq(r.quoteOf, postId), eq(r.deleted, false)))
							.orderBy((r) => r.createdAt, "desc"),
						200,
					),
				]);
			replyCounts.set(postId, replies.items.length);
			repostCounts.set(postId, reposts.items.length);
			quoteCounts.set(postId, quotes.items.length);
			if (reposts.items.some((r) => r.authorId === viewerId)) {
				repostedSet.add(postId);
			}
			if (bmark) bookmarkedSet.add(postId);

			const rmap = new Map<string, { count: number; mine: boolean }>();
			for (const rx of reacts.items) {
				const cur = rmap.get(rx.emoji) ?? { count: 0, mine: false };
				cur.count += 1;
				if (rx.actorId === viewerId) cur.mine = true;
				rmap.set(rx.emoji, cur);
			}
			reactionsMap.set(postId, rmap);

			if (votes.items.length > 0) {
				const counts: Record<string, number> = {};
				const mine: string[] = [];
				for (const v of votes.items) {
					counts[v.optionId] = (counts[v.optionId] ?? 0) + 1;
					if (v.actorId === viewerId) mine.push(v.optionId);
				}
				pollCountsMap.set(postId, counts);
				myVotesMap.set(postId, mine);
			}
		}

		return {
			refRows,
			replyCounts,
			repostCounts,
			quoteCounts,
			reactionsMap,
			pollCountsMap,
			myVotesMap,
			bookmarkedSet,
			repostedSet,
		};
	}, ctx);

	const out: Post[] = [];
	for (const row of rows) {
		const workspace = optWs(row.workspace);
		const workspaceName = await access.workspaceName(workspace);
		const author = safeJson<Actor>(row.authorJson, {
			id: row.authorId,
			kind: row.authorKind as Actor["kind"],
			handle: row.authorId,
			name: row.authorId,
			about: "",
			face: "",
		});
		let quotedPost: PostSummary | null = null;
		if (row.quoteOf) {
			const ref = hydrated.refRows.get(row.quoteOf);
			if (ref && (await access.canReadWorkspace(optWs(ref.workspace)))) {
				quotedPost = rowToSummary(
					ref,
					await access.workspaceName(optWs(ref.workspace)),
				);
			}
		}
		let repostedPost: PostSummary | null = null;
		if (row.repostOf) {
			const ref = hydrated.refRows.get(row.repostOf);
			if (ref && (await access.canReadWorkspace(optWs(ref.workspace)))) {
				repostedPost = rowToSummary(
					ref,
					await access.workspaceName(optWs(ref.workspace)),
				);
			}
		}
		const rmap = hydrated.reactionsMap.get(row.id);
		const reactions: ReactionSummary[] = rmap
			? [...rmap.entries()].map(([emoji, info]) => ({
					emoji,
					count: info.count,
					mine: info.mine,
				}))
			: [];
		const poll = row.deleted
			? null
			: safeJson<PollSpec | null>(row.pollJson, null);
		out.push({
			id: row.id,
			createdAt: row.createdAt,
			workspace,
			...(workspaceName ? { workspaceName } : {}),
			sourceSession: optSession(row.sourceSession),
			sourceEntry: optEntry(row.sourceEntry),
			author,
			text: row.deleted ? "" : row.text,
			replyTo: optStr(row.replyTo),
			rootId: optStr(row.rootId),
			quoteOf: optStr(row.quoteOf),
			quotedPost,
			repostOf: optStr(row.repostOf),
			repostedPost,
			mentions: safeJson<string[]>(row.mentionsJson, []),
			tags: safeJson<string[]>(row.tagsJson, []),
			media: row.deleted ? [] : safeJson<MediaRef[]>(row.mediaJson, []),
			card: row.deleted
				? null
				: safeJson<CardAttachment | null>(row.cardJson, null),
			poll,
			...(poll ? { pollCounts: hydrated.pollCountsMap.get(row.id) ?? {} } : {}),
			...(poll ? { myPollVotes: hydrated.myVotesMap.get(row.id) ?? [] } : {}),
			links: row.deleted ? [] : safeJson<LinkAttachment[]>(row.linksJson, []),
			replyCount: hydrated.replyCounts.get(row.id) ?? 0,
			repostCount: hydrated.repostCounts.get(row.id) ?? 0,
			quoteCount: hydrated.quoteCounts.get(row.id) ?? 0,
			reactions,
			bookmarked: hydrated.bookmarkedSet.has(row.id),
			reposted: hydrated.repostedSet.has(row.id),
			depth: row.depth,
			deleted: row.deleted,
		});
	}
	return out;
}
