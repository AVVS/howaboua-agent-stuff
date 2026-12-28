// Wikilink target resolution, connected slice selection, and graph construction.
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { GraphData, GraphEdge, GraphNode } from "../contract.ts";
import {
	normalizeNotePath,
	resolveRelativePath,
	stemOfPath,
} from "../markdown.ts";

export type NoteRow = {
	readonly id: string;
	readonly space: string;
	readonly path: string;
	readonly spacePath: string;
	readonly title: string;
	readonly description: string;
	readonly noteType: string;
	readonly tagsJson: string;
	readonly aliasesJson: string;
	readonly propertiesJson: string;
	readonly content: string;
	readonly pinned: boolean;
	readonly createdBy: string;
	readonly updatedBy: string;
	readonly createdAt: EpochMs;
	readonly updatedAt: EpochMs;
	readonly deleted: boolean;
};

export type LinkRow = {
	readonly key: string;
	readonly sourceId: string;
	readonly targetRaw: string;
	readonly targetId: string;
	readonly targetLabel: string;
	readonly context: string;
};

export function safeJson<T>(raw: string, fallback: T): T {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

function ghostNodeId(targetRaw: string): string {
	return `ghost:${targetRaw.trim().toLowerCase()}`;
}

function stripExt(path: string): string {
	return path.replace(/\.(md|markdown|txt)$/iu, "");
}

/**
 * Resolve a wikilink or relative markdown target against all live notes.
 * Preference order: same space > global space > other spaces;
 * match strength: exact path > path without ext > basename stem > title > alias.
 */
export function resolveLinkTarget(
	sourceSpace: string,
	sourcePath: string,
	targetRaw: string,
	notes: readonly NoteRow[],
	kind: "wikilink" | "markdown" = "wikilink",
): NoteRow | undefined {
	const cleaned = targetRaw.trim().replaceAll("\\", "/");
	if (!cleaned) return undefined;

	const relativeCandidate =
		kind === "markdown" || cleaned.startsWith("./") || cleaned.startsWith("../")
			? resolveRelativePath(sourcePath, cleaned).toLowerCase()
			: normalizeNotePath(cleaned).toLowerCase();
	const rawLower = cleaned.toLowerCase();
	const rawNoExt = stripExt(cleaned).toLowerCase();
	const rawStem = stemOfPath(cleaned).toLowerCase();

	let best: NoteRow | undefined;
	let bestScore = -1;

	for (const note of notes) {
		if (note.deleted) continue;
		const pathLower = note.path.toLowerCase();
		const pathNoExt = stripExt(note.path).toLowerCase();
		const stemLower = stemOfPath(note.path).toLowerCase();
		const titleLower = note.title.toLowerCase();
		const aliases = safeJson<string[]>(note.aliasesJson, []).map((a) =>
			a.toLowerCase(),
		);

		let matchRank = 0;
		if (pathLower === relativeCandidate || pathLower === rawLower) {
			matchRank = 50;
		} else if (
			pathNoExt === rawNoExt ||
			pathNoExt === stripExt(relativeCandidate)
		) {
			matchRank = 45;
		} else if (!cleaned.includes("/") && stemLower === rawStem) {
			matchRank = 35;
		} else if (titleLower === rawLower) {
			matchRank = 25;
		} else if (aliases.includes(rawLower)) {
			matchRank = 20;
		}
		if (matchRank === 0) continue;

		const spaceBonus =
			note.space === sourceSpace ? 10 : note.space === "" ? 5 : 0;
		const score = matchRank + spaceBonus;
		if (score > bestScore) {
			bestScore = score;
			best = note;
		}
	}

	return best;
}

/**
 * Given a readable set of notes and links, select the slice for a space.
 * If `space` is undefined, all readable notes are in focus (the overarching vault).
 * If `space` is provided and `includeConnected` is true, returns notes in `space`
 * (marked inFocus) plus any readable 1-hop linked neighbors across other spaces.
 */
export function selectSpaceSlice(
	readableNotes: readonly NoteRow[],
	links: readonly LinkRow[],
	space?: string,
	includeConnected = true,
): { readonly notes: NoteRow[]; readonly focusIds: Set<string> } {
	if (space === undefined) {
		const focusIds = new Set(readableNotes.map((n) => n.id));
		return { notes: [...readableNotes], focusIds };
	}

	const byId = new Map(readableNotes.map((n) => [n.id, n]));
	const focusIds = new Set(
		readableNotes.filter((n) => n.space === space).map((n) => n.id),
	);
	if (!includeConnected) {
		return {
			notes: readableNotes.filter((n) => focusIds.has(n.id)),
			focusIds,
		};
	}

	const includedIds = new Set(focusIds);
	for (const link of links) {
		if (!link.targetId) continue;
		if (focusIds.has(link.sourceId) && byId.has(link.targetId)) {
			includedIds.add(link.targetId);
		}
		if (focusIds.has(link.targetId) && byId.has(link.sourceId)) {
			includedIds.add(link.sourceId);
		}
	}

	return {
		notes: readableNotes.filter((n) => includedIds.has(n.id)),
		focusIds,
	};
}

export function buildGraphData(opts: {
	readonly readableNotes: readonly NoteRow[];
	readonly allLinks: readonly LinkRow[];
	readonly spaceNames: ReadonlyMap<string, string>;
	readonly space?: string;
	readonly includeConnected?: boolean;
	readonly centerNoteId?: string;
	readonly depth?: number;
	readonly includeGhosts?: boolean;
	readonly includeOrphans?: boolean;
	readonly tag?: string;
	readonly noteType?: string;
}): GraphData {
	const includeGhosts = opts.includeGhosts ?? true;
	const includeOrphans = opts.includeOrphans ?? true;
	const depth = Math.max(1, Math.min(3, opts.depth ?? 1));
	const readableById = new Map(opts.readableNotes.map((n) => [n.id, n]));

	let candidateNotes: NoteRow[];
	let focusIds: Set<string>;

	if (opts.centerNoteId) {
		const center = readableById.get(opts.centerNoteId);
		if (!center) {
			return {
				nodes: [],
				edges: [],
				stats: { notes: 0, ghosts: 0, links: 0, spaces: 0 },
			};
		}
		focusIds = new Set([center.id]);
		const visited = new Set([center.id]);
		let frontier = new Set([center.id]);
		for (let hop = 0; hop < depth; hop++) {
			const next = new Set<string>();
			for (const link of opts.allLinks) {
				if (!link.targetId) continue;
				if (frontier.has(link.sourceId) && readableById.has(link.targetId)) {
					if (!visited.has(link.targetId)) {
						visited.add(link.targetId);
						next.add(link.targetId);
					}
				}
				if (frontier.has(link.targetId) && readableById.has(link.sourceId)) {
					if (!visited.has(link.sourceId)) {
						visited.add(link.sourceId);
						next.add(link.sourceId);
					}
				}
			}
			frontier = next;
			if (frontier.size === 0) break;
		}
		candidateNotes = [...visited]
			.map((id) => readableById.get(id))
			.filter((n): n is NoteRow => n !== undefined);
	} else {
		const sliced = selectSpaceSlice(
			opts.readableNotes,
			opts.allLinks,
			opts.space,
			opts.includeConnected ?? true,
		);
		candidateNotes = sliced.notes;
		focusIds = sliced.focusIds;
	}

	const tagFilter = opts.tag?.trim().toLowerCase();
	const typeFilter = opts.noteType?.trim().toLowerCase();

	if (tagFilter || typeFilter) {
		candidateNotes = candidateNotes.filter((note) => {
			if (typeFilter && note.noteType.toLowerCase() !== typeFilter)
				return false;
			if (tagFilter) {
				const tags = safeJson<string[]>(note.tagsJson, []);
				if (
					!tags.some((t) => t === tagFilter || t.startsWith(`${tagFilter}/`))
				) {
					return false;
				}
			}
			return true;
		});
	}

	const keptNoteIds = new Set(candidateNotes.map((n) => n.id));
	const ghostMap = new Map<
		string,
		{ label: string; space: string; spaceName: string; degree: number }
	>();
	const edgeSet = new Set<string>();
	const edges: GraphEdge[] = [];
	const degreeMap = new Map<string, number>();

	const bumpDegree = (id: string) => {
		degreeMap.set(id, (degreeMap.get(id) ?? 0) + 1);
	};

	for (const link of opts.allLinks) {
		if (!keptNoteIds.has(link.sourceId)) continue;
		const sourceNote = readableById.get(link.sourceId);
		if (!sourceNote) continue;

		if (link.targetId) {
			if (!keptNoteIds.has(link.targetId) || link.sourceId === link.targetId) {
				continue;
			}
			const edgeKey = `${link.sourceId}\0${link.targetId}`;
			if (edgeSet.has(edgeKey)) continue;
			edgeSet.add(edgeKey);
			const targetNote = readableById.get(link.targetId);
			edges.push({
				source: link.sourceId,
				target: link.targetId,
				crossSpace: Boolean(
					targetNote && targetNote.space !== sourceNote.space,
				),
			});
			bumpDegree(link.sourceId);
			bumpDegree(link.targetId);
		} else if (
			includeGhosts &&
			(!opts.centerNoteId || link.sourceId === opts.centerNoteId)
		) {
			const gId = ghostNodeId(link.targetRaw);
			const edgeKey = `${link.sourceId}\0${gId}`;
			if (edgeSet.has(edgeKey)) continue;
			edgeSet.add(edgeKey);
			const prev = ghostMap.get(gId);
			if (prev) {
				prev.degree += 1;
			} else {
				ghostMap.set(gId, {
					label: link.targetLabel || link.targetRaw,
					space: sourceNote.space,
					spaceName: opts.spaceNames.get(sourceNote.space) ?? "Global",
					degree: 1,
				});
			}
			edges.push({
				source: link.sourceId,
				target: gId,
				crossSpace: false,
			});
			bumpDegree(link.sourceId);
		}
	}

	const noteNodes: GraphNode[] = [];
	const spaceSet = new Set<string>();
	for (const note of candidateNotes) {
		const degree = degreeMap.get(note.id) ?? 0;
		if (!includeOrphans && degree === 0 && !opts.centerNoteId) continue;
		spaceSet.add(note.space);
		noteNodes.push({
			id: note.id,
			label: note.title,
			path: note.path,
			space: note.space,
			spaceName: opts.spaceNames.get(note.space) ?? "Global",
			noteType: note.noteType,
			tags: safeJson<string[]>(note.tagsJson, []),
			degree,
			pinned: note.pinned,
			ghost: false,
			inFocus: focusIds.has(note.id),
		});
	}

	const ghostNodes: GraphNode[] = [];
	if (includeGhosts) {
		for (const [id, ghost] of ghostMap) {
			ghostNodes.push({
				id,
				label: ghost.label,
				path: normalizeNotePath(ghost.label),
				space: ghost.space,
				spaceName: ghost.spaceName,
				noteType: "unresolved",
				tags: [],
				degree: ghost.degree,
				pinned: false,
				ghost: true,
				inFocus: false,
			});
		}
	}

	return {
		nodes: [...noteNodes, ...ghostNodes],
		edges,
		stats: {
			notes: noteNodes.length,
			ghosts: ghostNodes.length,
			links: edges.length,
			spaces: spaceSet.size,
		},
	};
}
