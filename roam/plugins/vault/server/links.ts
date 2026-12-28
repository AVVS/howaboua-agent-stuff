// Thin server-side adapter between live Roam notes and the Blood-compiled Oxide WASM engine.
import type { EpochMs, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { GraphData, NoteSource } from "../contract.ts";
import type {
	OxideGraphOut,
	OxideStoredLinkInput,
	OxideVaultNoteInput,
} from "../oxide/bridge.ts";

export type NoteRow = {
	readonly id: string;
	readonly source: NoteSource;
	readonly space: string;
	readonly workspaceId: WorkspaceId;
	readonly thingId?: ThingId;
	readonly machine?: MachineId;
	readonly projectRoot?: string;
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
};

export type LinkRow = {
	readonly key: string;
	readonly sourceId: string;
	readonly targetRaw: string;
	readonly targetId: string;
	readonly targetLabel: string;
	readonly context: string;
};

export interface DecodedNoteMeta {
	readonly tags: string[];
	readonly aliases: string[];
	readonly properties: Record<string, string>;
}

function safeJson<T>(raw: string, fallback: T): T {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function decodeNoteMeta(note: NoteRow): DecodedNoteMeta {
	return {
		tags: safeJson<string[]>(note.tagsJson, []),
		aliases: safeJson<string[]>(note.aliasesJson, []),
		properties: safeJson<Record<string, string>>(note.propertiesJson, {}),
	};
}

function toOxideNote(
	note: NoteRow,
	spaceNames?: ReadonlyMap<string, string>,
	meta?: DecodedNoteMeta,
): OxideVaultNoteInput {
	const decoded = meta ?? decodeNoteMeta(note);
	return {
		id: note.id,
		space: note.space,
		space_name: spaceNames?.get(note.space) ?? (note.space || "Global"),
		path: note.path,
		title: note.title,
		note_type: note.noteType,
		tags: decoded.tags,
		aliases: decoded.aliases,
		pinned: note.pinned,
		content: note.content,
	};
}

export function toOxideNotes(
	notes: readonly NoteRow[],
	spaceNames?: ReadonlyMap<string, string>,
	decodedMap?: ReadonlyMap<string, DecodedNoteMeta>,
): OxideVaultNoteInput[] {
	return notes.map((n) => toOxideNote(n, spaceNames, decodedMap?.get(n.id)));
}

export function toStoredLinks(
	links: readonly LinkRow[],
): OxideStoredLinkInput[] {
	return links.map((l) => ({
		source_id: l.sourceId,
		target_raw: l.targetRaw,
		target_id: l.targetId,
		target_label: l.targetLabel,
	}));
}

export function mapOxideGraphOut(out: OxideGraphOut): GraphData {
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
