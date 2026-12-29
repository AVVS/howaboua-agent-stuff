import type { Post, TimelinePage } from "../contract.ts";
import { comparePostOrder } from "../server/parse.ts";

// A suspended tab can miss more than one page. Stop at the loaded boundary
// even if that particular post has since been removed or muted.
export async function refreshTimeline(
	loadedBoundary: () => Post | undefined,
	read: (before?: string) => Promise<TimelinePage>,
) {
	const first = await read();
	const posts = [...first.posts];
	let cursor = first.nextCursor;
	while (cursor) {
		const boundary = loadedBoundary();
		const last = posts.at(-1);
		if (!boundary || !last || comparePostOrder(last, boundary) >= 0) break;
		const next = await read(cursor);
		posts.push(...next.posts);
		cursor = next.nextCursor;
	}
	return { ...first, posts, nextCursor: cursor };
}

// The tag query covered the loaded range. Only its results still belong here.
export function reconcileTagTimeline(
	fresh: readonly Post[],
	head: Post | undefined,
) {
	const incoming: Post[] = [];
	const merged: Post[] = [];
	for (const post of fresh) {
		if (head && comparePostOrder(post, head) < 0) incoming.push(post);
		else merged.push(post);
	}
	return { incoming, merged };
}

export function prependPosts(
	current: readonly Post[],
	incoming: readonly Post[],
) {
	const seen = new Set(current.map((p) => p.id));
	return [...incoming.filter((p) => !seen.has(p.id)), ...current].sort(
		comparePostOrder,
	);
}

export function reconcileTimeline(
	current: readonly Post[],
	fresh: readonly Post[],
	unavailable: ReadonlySet<string>,
	head: Post | undefined,
) {
	const freshById = new Map(fresh.map((p) => [p.id, p]));
	const currentIds = new Set(current.map((p) => p.id));
	const incoming = fresh.filter(
		(p) => !currentIds.has(p.id) && (!head || comparePostOrder(p, head) < 0),
	);
	// Absence from the newest page does not mean a paged post was deleted.
	const merged: Post[] = [];
	for (const post of current) {
		if (unavailable.has(post.id)) continue;
		const next = freshById.get(post.id) ?? post;
		if (next.repostedPost && unavailable.has(next.repostedPost.id)) continue;
		merged.push(
			next.quotedPost && unavailable.has(next.quotedPost.id)
				? { ...next, quotedPost: null }
				: next,
		);
	}
	return { incoming, merged };
}
