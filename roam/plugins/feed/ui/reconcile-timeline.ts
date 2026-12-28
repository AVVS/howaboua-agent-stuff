import type { Post } from "../contract.ts";

export function reconcileTimeline(
	current: readonly Post[],
	fresh: readonly Post[],
	unavailable: ReadonlySet<string>,
) {
	const freshById = new Map(fresh.map((p) => [p.id, p]));
	const currentIds = new Set(current.map((p) => p.id));
	const newestCurrentAt = current[0]?.createdAt ?? 0;
	const incoming = fresh.filter(
		(p) => !currentIds.has(p.id) && p.createdAt >= newestCurrentAt,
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
