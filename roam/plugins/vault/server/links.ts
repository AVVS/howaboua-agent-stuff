// Thin server-side adapter between SQLite rows and the Blood-compiled Oxide WASM engine.
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { GraphData } from "../contract.ts";
import {
	oxideBuildGraph,
	oxideResolveTarget,
	type OxideStoredLinkInput,
	type OxideVaultNoteInput,
} from "../oxide/bridge.ts";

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

export function toOxideNotes(
	notes: readonly NoteRow[],
	spaceNames?: ReadonlyMap<string, string>,
): OxideVaultNoteInput[] {
	return notes
		.filter((n) => !n.deleted)
		.map((n) => ({
			id: n.id,
			space: n.space,
			space_name: spaceNames?.get(n.space) ?? (n.space || "Global"),
			path: n.path,
			title: n.title,
			note_type: n.noteType,
			tags: safeJson<string[]>(n.tagsJson, []),
			aliases: safeJson<string[]>(n.aliasesJson, []),
			pinned: n.pinned,
			content: n.content,
		}));
}

export function resolveLinkTarget(
	sourceSpace: string,
	sourcePath: string,
	targetRaw: string,
	notes: readonly NoteRow[],
	kind: "wikilink" | "markdown" = "wikilink",
): NoteRow | undefined {
	const res = oxideResolveTarget(
		sourceSpace,
		sourcePath,
		targetRaw,
		kind,
		toOxideNotes(notes),
	);
	if (!res.found) return undefined;
	return notes.find((n) => n.id === res.note_id);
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
	const oxideNotes = toOxideNotes(opts.readableNotes, opts.spaceNames);
	const oxideLinks: OxideStoredLinkInput[] = opts.allLinks.map((l) => ({
		source_id: l.sourceId,
		target_raw: l.targetRaw,
		target_id: l.targetId,
		target_label: l.targetLabel,
	}));
	const out = oxideBuildGraph({
		notes: oxideNotes,
		links: oxideLinks,
		hasSpaceFilter: opts.space !== undefined,
		spaceFilter: opts.space ?? "",
		includeConnected: opts.includeConnected ?? true,
		centerNoteId: opts.centerNoteId ?? "",
		depth: opts.depth ?? 1,
		includeGhosts: opts.includeGhosts ?? true,
		includeOrphans: opts.includeOrphans ?? true,
		tagFilter: opts.tag ?? "",
		typeFilter: opts.noteType ?? "",
	});
	return {
		nodes: out.nodes.map((n) => ({
			id: n.id,
			label: n.label,
			path: n.path,
			space: n.space,
			spaceName: n.space_name,
			noteType: n.note_type,
			tags: n.tags,
			degree: n.degree,
			pinned: n.pinned,
			ghost: n.ghost,
			inFocus: n.in_focus,
		})),
		edges: out.edges.map((e) => ({
			source: e.source,
			target: e.target,
			crossSpace: e.cross_space,
		})),
		stats: out.stats,
	};
}
