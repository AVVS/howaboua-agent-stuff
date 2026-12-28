// VaultServiceHost: SQLite storage, link indexing, full-text search, daily notes, canvases, and import/export.
import {
	type EpochMs,
	epochNow,
	eq,
	int,
	invalid,
	query,
	type Static,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type {
	Backlink,
	CanvasDetail,
	CanvasEdge,
	CanvasNode,
	CanvasSummary,
	CanvasViewport,
	CompletionItem,
	DiagnosticItem,
	EmbedResult,
	ExportedNote,
	GraphData,
	ImportFileInput,
	NoteDetail,
	NotePatch,
	NoteSummary,
	OutgoingLink,
	OverviewResult,
	SaveCanvasInput,
	SaveNoteInput,
	SearchHit,
	SpaceInfo,
	UnlinkedMention,
} from "../contract.ts";
import { MAX_NOTE_BYTES } from "../contract.ts";
import {
	applyNoteEdits,
	defaultDailyTemplate,
	normalizeNotePath,
} from "../markdown.ts";
import {
	type OxideSpaceScope,
	OxideVaultIndex,
	oxideLinkMention,
	oxideParseNote,
	oxideResolveDaily,
} from "../oxide/bridge.ts";
import {
	type RoamContext,
	type RoamFacetHost,
	vaultPlugin,
} from "../plugin.ts";
import {
	AccessChecker,
	normalizeSpace,
	type VaultCaller,
	workspaceOfSession,
} from "./access.ts";
import { normalizeDailyFolder, readDailyFolderForSpace } from "./kind.ts";
import {
	type DecodedNoteMeta,
	decodeNoteMeta,
	type LinkRow,
	mapOxideGraphOut,
	type NoteRow,
	safeJson,
	selectSpaceSlice,
	toOxideNote,
	toOxideNotes,
	toStoredLinks,
} from "./links.ts";
import { CanvasesTable, LinksTable, NotesTable } from "./tables.ts";

type CanvasRow = {
	readonly id: string;
	readonly space: string;
	readonly name: string;
	readonly nodesJson: string;
	readonly edgesJson: string;
	readonly viewportJson: string;
	readonly createdAt: EpochMs;
	readonly updatedAt: EpochMs;
	readonly deleted: boolean;
};

function resolveCallerSpace(caller: VaultCaller, raw?: string | null): string {
	const trimmed = raw?.trim();
	if (trimmed?.toLowerCase() === "session" && caller.kind === "session") {
		return workspaceOfSession(caller.session);
	}
	return normalizeSpace(raw);
}

const WIKILINK_UNSAFE_RE = /[\]|#\r\n]/;

function stripNoteExtension(path: string): string {
	return path.replace(/\.(?:markdown|md|txt)$/iu, "");
}

function stemOfNotePath(path: string): string {
	const slash = path.lastIndexOf("/");
	const base = slash === -1 ? path : path.slice(slash + 1);
	return stripNoteExtension(base);
}

/**
 * Picks the cleanest wikilink target string that resolves strictly to `target.id`
 * from `source` under both the caller's readable scope and the persisted link index.
 * Returns `undefined` when no wikilink can unambiguously target `target.id`.
 */
function resolveUnambiguousMentionTarget(
	oxideIndex: OxideVaultIndex,
	source: { readonly space: string; readonly path: string },
	target: {
		readonly id: string;
		readonly title: string;
		readonly path: string;
	},
	scope: OxideSpaceScope,
): string | undefined {
	const rawCandidates = [
		target.title.trim(),
		stemOfNotePath(target.path).trim(),
		stripNoteExtension(target.path).trim(),
		target.path.trim(),
	];
	const seen = new Set<string>();
	for (const candidate of rawCandidates) {
		if (!candidate || WIKILINK_UNSAFE_RE.test(candidate)) continue;
		const key = candidate.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const byCaller = oxideIndex.resolveTarget({
			sourceSpace: source.space,
			sourcePath: source.path,
			targetRaw: candidate,
			kind: "wikilink",
			scope,
		});
		if (!byCaller.found || byCaller.note_id !== target.id) continue;
		const byIndex = oxideIndex.resolveTarget({
			sourceSpace: source.space,
			sourcePath: source.path,
			targetRaw: candidate,
			kind: "wikilink",
		});
		if (!byIndex.found || byIndex.note_id !== target.id) continue;
		return candidate;
	}
	return undefined;
}

async function collectAll<T>(iter: AsyncIterable<T>): Promise<T[]> {
	const out: T[] = [];
	for await (const row of iter) out.push(row);
	return out;
}

const liveNotesQuery = query(NotesTable)
	.where((r) => eq(r.deleted, false))
	.orderBy((r) => r.updatedAt, "desc");

const allLinksQuery = query(LinksTable);

const liveCanvasesQuery = query(CanvasesTable)
	.where((r) => eq(r.deleted, false))
	.orderBy((r) => r.updatedAt, "desc");

const DEFAULT_VIEWPORT: CanvasViewport = { x: 0, y: 0, zoom: 1 };

export const VaultServiceHost = vaultPlugin.local("service-host", {
	version: 1,
	params: {},
	members: { revision: int() },
});

export interface VaultService {
	getRevision(): number;
	subscribeRevision(listener: (rev: number) => void): () => void;
	checkNote(
		caller: VaultCaller,
		id: string,
		ctx: RoamContext,
	): Promise<boolean>;
	overview(
		caller: VaultCaller,
		opts: { space?: string; includeConnected?: boolean },
		ctx: RoamContext,
	): Promise<OverviewResult>;
	getNote(
		caller: VaultCaller,
		ref: { id?: string; space?: string; path?: string },
		ctx: RoamContext,
	): Promise<NoteDetail>;
	getNoteByPath(
		caller: VaultCaller,
		space: string | undefined,
		path: string,
		ctx: RoamContext,
	): Promise<NoteDetail | null>;
	saveNote(
		caller: VaultCaller,
		input: Static<typeof SaveNoteInput>,
		ctx: RoamContext,
		authorOverride?: string,
	): Promise<NoteDetail>;
	editNote(
		caller: VaultCaller,
		ref: { id?: string; space?: string; path?: string },
		edits: readonly Static<typeof NotePatch>[],
		ctx: RoamContext,
	): Promise<NoteDetail>;
	appendNote(
		caller: VaultCaller,
		ref: { id?: string; space?: string; path?: string },
		text: string,
		ctx: RoamContext,
	): Promise<NoteDetail>;
	renameNote(
		caller: VaultCaller,
		opts: { id: string; path: string; space?: string; updateLinks?: boolean },
		ctx: RoamContext,
	): Promise<NoteDetail>;
	deleteNote(
		caller: VaultCaller,
		ref: { id?: string; space?: string; path?: string },
		ctx: RoamContext,
	): Promise<boolean>;
	togglePin(
		caller: VaultCaller,
		id: string,
		pinned: boolean,
		ctx: RoamContext,
	): Promise<NoteSummary>;
	openDaily(
		caller: VaultCaller,
		opts: { date?: string; space?: string; folder?: string; append?: string },
		ctx: RoamContext,
	): Promise<NoteDetail>;
	search(
		caller: VaultCaller,
		opts: {
			query: string;
			space?: string;
			includeConnected?: boolean;
			tag?: string;
			noteType?: string;
			limit?: number;
		},
		ctx: RoamContext,
	): Promise<SearchHit[]>;
	graph(
		caller: VaultCaller,
		opts: {
			space?: string;
			includeConnected?: boolean;
			centerNoteId?: string;
			depth?: number;
			includeGhosts?: boolean;
			includeOrphans?: boolean;
			tag?: string;
			noteType?: string;
		},
		ctx: RoamContext,
	): Promise<GraphData>;
	listCanvases(
		caller: VaultCaller,
		space: string | undefined,
		ctx: RoamContext,
	): Promise<CanvasSummary[]>;
	getCanvas(
		caller: VaultCaller,
		id: string,
		ctx: RoamContext,
	): Promise<CanvasDetail>;
	saveCanvas(
		caller: VaultCaller,
		input: Static<typeof SaveCanvasInput>,
		ctx: RoamContext,
	): Promise<CanvasDetail>;
	deleteCanvas(
		caller: VaultCaller,
		id: string,
		ctx: RoamContext,
	): Promise<boolean>;
	importNotes(
		caller: VaultCaller,
		opts: {
			space?: string;
			overwrite?: boolean;
			files: readonly Static<typeof ImportFileInput>[];
		},
		ctx: RoamContext,
	): Promise<{ created: number; updated: number; skipped: number }>;
	exportNotes(
		caller: VaultCaller,
		space: string | undefined,
		ctx: RoamContext,
	): Promise<ExportedNote[]>;
	resolveTarget(
		caller: VaultCaller,
		opts: { fromNoteId?: string; space?: string; targetRaw: string },
		ctx: RoamContext,
	): Promise<{
		note: NoteSummary | null;
		suggestedPath: string;
		suggestedSpace: string;
	}>;
	diagnose(
		caller: VaultCaller,
		opts: { noteId?: string; space?: string },
		ctx: RoamContext,
	): Promise<DiagnosticItem[]>;
	unlinkedMentions(
		caller: VaultCaller,
		noteId: string,
		ctx: RoamContext,
	): Promise<UnlinkedMention[]>;
	linkMention(
		caller: VaultCaller,
		opts: {
			sourceNoteId: string;
			targetNoteId: string;
			line: number;
			matchedText: string;
		},
		ctx: RoamContext,
	): Promise<boolean>;
	complete(
		caller: VaultCaller,
		opts: {
			query: string;
			mode?: "link" | "tag";
			fromNoteId?: string;
			space?: string;
			dailyFolder?: string;
		},
		ctx: RoamContext,
	): Promise<CompletionItem[]>;
	embed(
		caller: VaultCaller,
		opts: {
			fromNoteId?: string;
			space?: string;
			targetRaw: string;
			subpath?: string;
			subpathKind?: "none" | "heading" | "block";
		},
		ctx: RoamContext,
	): Promise<EmbedResult>;
}

function todayIsoLocal(): string {
	const d = new Date();
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

function spacePathKey(space: string, path: string): string {
	return `${space}\t${path.toLowerCase()}`;
}

function noteMetadata(path: string, content: string) {
	const parsed = oxideParseNote(path, content);
	const propsObj: Record<string, string> = {};
	for (const p of parsed.properties) {
		propsObj[p.key] = p.value;
	}
	return {
		title: parsed.title,
		description: parsed.description,
		noteType: parsed.note_type,
		tagsJson: JSON.stringify(parsed.tags),
		aliasesJson: JSON.stringify(parsed.aliases),
		propertiesJson: JSON.stringify(propsObj),
	};
}

interface CachedState {
	revision: number;
	notes: NoteRow[];
	notesById: Map<string, NoteRow>;
	decodedMeta: Map<string, DecodedNoteMeta>;
	links: LinkRow[];
	linksBySource: Map<string, LinkRow[]>;
	linksByTarget: Map<string, LinkRow[]>;
	canvases: CanvasRow[];
	distinctSpaces: string[];
}

function indexLinkLists(links: readonly LinkRow[]): {
	linksBySource: Map<string, LinkRow[]>;
	linksByTarget: Map<string, LinkRow[]>;
} {
	const linksBySource = new Map<string, LinkRow[]>();
	const linksByTarget = new Map<string, LinkRow[]>();
	for (const link of links) {
		let srcList = linksBySource.get(link.sourceId);
		if (!srcList) {
			srcList = [];
			linksBySource.set(link.sourceId, srcList);
		}
		srcList.push(link);
		if (link.targetId) {
			let tgtList = linksByTarget.get(link.targetId);
			if (!tgtList) {
				tgtList = [];
				linksByTarget.set(link.targetId, tgtList);
			}
			tgtList.push(link);
		}
	}
	return { linksBySource, linksByTarget };
}

export function serveVaultService(
	host: RoamFacetHost,
	deps: { onReady: (service: VaultService) => void },
) {
	host.serve(VaultServiceHost, (_params, self) => {
		const runtimeReg = self.registry(ServerRuntime);
		const notesTable = self.table(NotesTable);
		const linksTable = self.table(LinksTable);
		const canvasesTable = self.table(CanvasesTable);

		// Persistent stateful Blood WASM index + revision-keyed in-memory snapshot cache.
		const oxideIndex = new OxideVaultIndex();
		const knownSpaceNames = new Map<string, string>([["", "Global"]]);
		let stateCache: CachedState | null = null;
		let oxideSynced = false;

		const revisionListeners = new Set<(rev: number) => void>();
		let revision = 0;
		const revisionW = self.writable(revision);
		const revisionOut = self.derive([revisionW], ([v]) => v);

		const bumpRevision = () => {
			revision += 1;
			revisionW.set(revision);
			for (const fn of revisionListeners) fn(revision);
		};

		const invalidateCaches = () => {
			stateCache = null;
			oxideSynced = false;
		};

		const syncSpaceNamesToIndex = (spaceNames: ReadonlyMap<string, string>) => {
			const changed: { key: string; value: string }[] = [];
			for (const [space, name] of spaceNames) {
				if (knownSpaceNames.get(space) !== name) {
					knownSpaceNames.set(space, name);
					changed.push({ key: space, value: name });
				}
			}
			if (changed.length > 0 && oxideSynced) {
				oxideIndex.setSpaceNames(changed);
			}
		};

		const buildCachedState = (
			notes: NoteRow[],
			links: LinkRow[],
			canvases: CanvasRow[],
			rev: number,
		): CachedState => {
			const notesById = new Map<string, NoteRow>();
			const decodedMeta = new Map<string, DecodedNoteMeta>();
			const spaceSet = new Set<string>();
			for (const n of notes) {
				notesById.set(n.id, n);
				decodedMeta.set(n.id, decodeNoteMeta(n));
				spaceSet.add(n.space);
			}
			const { linksBySource, linksByTarget } = indexLinkLists(links);
			return {
				revision: rev,
				notes,
				notesById,
				decodedMeta,
				links,
				linksBySource,
				linksByTarget,
				canvases,
				distinctSpaces: [...spaceSet],
			};
		};

		const readAllState = async (ctx: RoamContext): Promise<CachedState> => {
			if (stateCache && stateCache.revision === revision && oxideSynced) {
				return stateCache;
			}
			const raw = await self.tx(async (tx) => {
				const [notes, links, canvases] = await Promise.all([
					collectAll(tx.rows(notesTable, liveNotesQuery)),
					collectAll(tx.rows(linksTable, allLinksQuery)),
					collectAll(tx.rows(canvasesTable, liveCanvasesQuery)),
				]);
				return { notes, links, canvases };
			}, ctx);
			const next = buildCachedState(
				raw.notes,
				raw.links,
				raw.canvases,
				revision,
			);
			oxideIndex.syncVault(
				toOxideNotes(next.notes, knownSpaceNames, next.decodedMeta),
				toStoredLinks(next.links),
			);
			oxideSynced = true;
			stateCache = next;
			return next;
		};

		const commitCacheDelta = (opts: {
			readonly upsertedNotes?: readonly NoteRow[];
			readonly removedNoteIds?: readonly string[];
			readonly replacedLinkSources?: readonly string[];
			readonly newLinks?: readonly LinkRow[];
			readonly upsertedCanvas?: CanvasRow;
			readonly removedCanvasId?: string;
		}) => {
			bumpRevision();
			if (!stateCache || !oxideSynced) {
				invalidateCaches();
				return;
			}
			const cache = stateCache;
			let notesChanged = false;

			if (opts.removedNoteIds && opts.removedNoteIds.length > 0) {
				const removed = new Set(opts.removedNoteIds);
				cache.notes = cache.notes.filter((n) => !removed.has(n.id));
				for (const id of removed) {
					cache.notesById.delete(id);
					cache.decodedMeta.delete(id);
				}
				notesChanged = true;
			}

			if (opts.upsertedNotes && opts.upsertedNotes.length > 0) {
				const upsertedIds = new Set(opts.upsertedNotes.map((n) => n.id));
				const remaining = cache.notes.filter((n) => !upsertedIds.has(n.id));
				const sortedUpserts = [...opts.upsertedNotes].sort(
					(a, b) => Number(b.updatedAt) - Number(a.updatedAt),
				);
				cache.notes = [...sortedUpserts, ...remaining];
				for (const n of opts.upsertedNotes) {
					cache.notesById.set(n.id, n);
					cache.decodedMeta.set(n.id, decodeNoteMeta(n));
				}
				notesChanged = true;
			}

			if (notesChanged) {
				const spaceSet = new Set<string>();
				for (const n of cache.notes) spaceSet.add(n.space);
				cache.distinctSpaces = [...spaceSet];
			}

			if (
				(opts.replacedLinkSources && opts.replacedLinkSources.length > 0) ||
				(opts.newLinks && opts.newLinks.length > 0)
			) {
				const replaced = new Set(opts.replacedLinkSources ?? []);
				const kept = cache.links.filter((l) => !replaced.has(l.sourceId));
				const added = opts.newLinks ?? [];
				cache.links = [...kept, ...added];
				const { linksBySource, linksByTarget } = indexLinkLists(cache.links);
				cache.linksBySource = linksBySource;
				cache.linksByTarget = linksByTarget;
				oxideIndex.setNoteLinks([...replaced], toStoredLinks(added));
			}

			if (opts.upsertedCanvas) {
				const c = opts.upsertedCanvas;
				cache.canvases = [
					c,
					...cache.canvases.filter((existing) => existing.id !== c.id),
				];
			}
			if (opts.removedCanvasId) {
				cache.canvases = cache.canvases.filter(
					(existing) => existing.id !== opts.removedCanvasId,
				);
			}

			cache.revision = revision;
		};

		const filterReadable = async (
			access: AccessChecker,
			state: CachedState,
		): Promise<{
			readableNotes: NoteRow[];
			readableById: Map<string, NoteRow>;
			spaceNames: Map<string, string>;
			spaceKinds: Map<string, SpaceInfo["kind"]>;
			scope: OxideSpaceScope;
		}> => {
			const distinctSpaces = state.distinctSpaces;
			const checks = await Promise.all(
				distinctSpaces.map(async (sp) => ({
					space: sp,
					ok: await access.canReadSpace(sp),
				})),
			);
			const allowed = new Set(checks.filter((c) => c.ok).map((c) => c.space));
			const metaEntries = await Promise.all(
				[...allowed].map(
					async (sp) => [sp, await access.spaceMeta(sp)] as const,
				),
			);
			const spaceNames = new Map<string, string>();
			const spaceKinds = new Map<string, SpaceInfo["kind"]>();
			for (const [sp, meta] of metaEntries) {
				spaceNames.set(sp, meta.name);
				spaceKinds.set(sp, meta.kind);
			}
			syncSpaceNamesToIndex(spaceNames);

			const allAllowed = allowed.size === distinctSpaces.length;
			const readableNotes = allAllowed
				? state.notes
				: state.notes.filter((n) => allowed.has(n.space));
			const readableById = allAllowed
				? state.notesById
				: new Map(readableNotes.map((n) => [n.id, n]));
			const scope: OxideSpaceScope = allAllowed
				? { restrictSpaces: false, allowedSpaces: [] }
				: { restrictSpaces: true, allowedSpaces: [...allowed] };
			return { readableNotes, readableById, spaceNames, spaceKinds, scope };
		};

		const linkCounts = (
			readableIds: ReadonlySet<string>,
			links: readonly LinkRow[],
		) => {
			const outCount = new Map<string, number>();
			const backCount = new Map<string, number>();
			for (const link of links) {
				if (!readableIds.has(link.sourceId)) continue;
				outCount.set(link.sourceId, (outCount.get(link.sourceId) ?? 0) + 1);
				if (link.targetId && readableIds.has(link.targetId)) {
					backCount.set(link.targetId, (backCount.get(link.targetId) ?? 0) + 1);
				}
			}
			return { outCount, backCount };
		};

		const toSummary = (
			note: NoteRow,
			state: CachedState,
			spaceNames: ReadonlyMap<string, string>,
			outCount: ReadonlyMap<string, number>,
			backCount: ReadonlyMap<string, number>,
		): NoteSummary => {
			const meta = state.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
			return {
				id: note.id,
				space: note.space,
				spaceName: spaceNames.get(note.space) ?? (note.space || "Global"),
				path: note.path,
				title: note.title,
				description: note.description,
				noteType: note.noteType,
				tags: meta.tags,
				aliases: meta.aliases,
				pinned: note.pinned,
				outLinkCount: outCount.get(note.id) ?? 0,
				backlinkCount: backCount.get(note.id) ?? 0,
				updatedAt: note.updatedAt,
				createdAt: note.createdAt,
				updatedBy: note.updatedBy,
			};
		};

		const hydrateDetail = async (
			note: NoteRow,
			access: AccessChecker,
			readableById: ReadonlyMap<string, NoteRow>,
			state: CachedState,
			spaceNames: ReadonlyMap<string, string>,
		): Promise<NoteDetail> => {
			const spaceMeta = await access.spaceMeta(note.space);
			const outgoing: OutgoingLink[] = [];
			const backlinks: Backlink[] = [];

			for (const link of state.linksBySource.get(note.id) ?? []) {
				const target = link.targetId
					? readableById.get(link.targetId)
					: undefined;
				outgoing.push({
					targetRaw: link.targetRaw,
					targetId: target ? target.id : null,
					targetTitle: target
						? target.title
						: link.targetLabel || link.targetRaw,
					targetPath: target ? target.path : null,
					targetSpace: target ? target.space : null,
					label: link.targetLabel || link.targetRaw,
					resolved: Boolean(target),
				});
			}

			for (const link of state.linksByTarget.get(note.id) ?? []) {
				const source = readableById.get(link.sourceId);
				if (source) {
					backlinks.push({
						sourceId: source.id,
						sourceSpace: source.space,
						sourceSpaceName:
							spaceNames.get(source.space) ?? (source.space || "Global"),
						sourcePath: source.path,
						sourceTitle: source.title,
						sourceType: source.noteType,
						context: link.context,
					});
				}
			}

			const meta = state.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
			return {
				id: note.id,
				space: note.space,
				spaceName: spaceNames.get(note.space) ?? spaceMeta.name,
				path: note.path,
				title: note.title,
				description: note.description,
				noteType: note.noteType,
				tags: meta.tags,
				aliases: meta.aliases,
				properties: meta.properties,
				content: note.content,
				pinned: note.pinned,
				createdBy: note.createdBy,
				updatedBy: note.updatedBy,
				createdAt: note.createdAt,
				updatedAt: note.updatedAt,
				outgoing,
				backlinks,
			};
		};

		const reindexNoteLinksInTx = async (
			tx: Parameters<Parameters<typeof self.tx>[0]>[0],
			targetNoteIds: ReadonlySet<string>,
			allNotes: readonly NoteRow[],
			upsertedInTx: readonly NoteRow[],
			removedIdsInTx: readonly string[],
		): Promise<{ rebuiltSources: string[]; newLinks: LinkRow[] }> => {
			const byId = new Map(allNotes.map((n) => [n.id, n]));
			const existingLinks =
				stateCache && stateCache.revision === revision
					? stateCache.links
					: await collectAll(tx.rows(linksTable, allLinksQuery));

			// Ensure the WASM index reflects the post-mutation notes in this tx.
			if (!oxideSynced) {
				oxideIndex.syncVault(
					toOxideNotes(allNotes, knownSpaceNames),
					toStoredLinks(existingLinks),
				);
				oxideSynced = true;
			} else {
				for (const id of removedIdsInTx) {
					oxideIndex.removeNote(id);
				}
				for (const note of upsertedInTx) {
					oxideIndex.upsertNote(toOxideNote(note, knownSpaceNames));
				}
			}

			// Build lowercased lookup keys for every mutated/touched note so existing resolved links
			// whose target can switch (e.g. local `plan.md` shadowing Global `plan.md`) get reindexed.
			const affectedKeys = new Set<string>();
			const addLookupKeys = (note: NoteRow) => {
				const pathL = note.path.trim().replaceAll("\\", "/").toLowerCase();
				const noExt = pathL.replace(/\.(md|markdown|txt)$/i, "");
				const slash = noExt.lastIndexOf("/");
				const stem = slash >= 0 ? noExt.slice(slash + 1) : noExt;
				if (pathL) affectedKeys.add(pathL);
				if (noExt) affectedKeys.add(noExt);
				if (stem) affectedKeys.add(stem);
				const titleL = note.title.trim().toLowerCase();
				if (titleL) affectedKeys.add(titleL);
				const meta = decodeNoteMeta(note);
				for (const alias of meta.aliases) {
					const aliasL = alias.trim().toLowerCase();
					if (aliasL) affectedKeys.add(aliasL);
				}
			};
			for (const note of upsertedInTx) addLookupKeys(note);
			for (const id of targetNoteIds) {
				const note = byId.get(id);
				if (note) addLookupKeys(note);
			}

			// Re-resolve any unresolved links, links touching a modified/deleted note,
			// or links whose raw target matches any key of a created/renamed/aliased note.
			const notesToRebuild = new Set<string>(targetNoteIds);
			for (const link of existingLinks) {
				if (
					link.targetId === "" ||
					targetNoteIds.has(link.targetId) ||
					targetNoteIds.has(link.sourceId)
				) {
					notesToRebuild.add(link.sourceId);
					continue;
				}
				if (affectedKeys.size > 0) {
					const rawL = link.targetRaw
						.trim()
						.replaceAll("\\", "/")
						.toLowerCase();
					const rawNoExt = rawL.replace(/\.(md|markdown|txt)$/i, "");
					const slash = rawNoExt.lastIndexOf("/");
					const rawStem = slash >= 0 ? rawNoExt.slice(slash + 1) : rawNoExt;
					if (
						affectedKeys.has(rawL) ||
						affectedKeys.has(rawNoExt) ||
						affectedKeys.has(rawStem)
					) {
						notesToRebuild.add(link.sourceId);
					}
				}
			}

			for (const link of existingLinks) {
				if (notesToRebuild.has(link.sourceId)) {
					await tx.delete(linksTable, { key: link.key });
				}
			}

			const liveToRebuild = [...notesToRebuild].filter((id) => {
				const n = byId.get(id);
				return Boolean(n && !n.deleted);
			});

			const newLinks: LinkRow[] = [];
			if (liveToRebuild.length > 0) {
				const resolvedBatch = oxideIndex.buildLinksBatch(liveToRebuild);
				const perSourceIdx = new Map<string, number>();
				for (const r of resolvedBatch) {
					const idx = perSourceIdx.get(r.source_id) ?? 0;
					perSourceIdx.set(r.source_id, idx + 1);
					const row: LinkRow = {
						key: `${r.source_id}\t${idx}\t${r.target_raw.toLowerCase().slice(0, 120)}`,
						sourceId: r.source_id,
						targetRaw: r.target_raw,
						targetId: r.target_id,
						targetLabel: r.target_label,
						context: r.context,
					};
					newLinks.push(row);
					await tx.put(linksTable, row);
				}
			}

			return { rebuiltSources: [...notesToRebuild], newLinks };
		};

		const resolveNoteRef = async (
			caller: VaultCaller,
			ref: { id?: string; space?: string; path?: string },
			ctx: RoamContext,
		) => {
			const access = new AccessChecker(caller, runtimeReg.value, ctx);
			const state = await readAllState(ctx);
			const { readableNotes, readableById, spaceNames, scope } =
				await filterReadable(access, state);

			let found: NoteRow | undefined;
			if (ref.id) {
				found = readableById.get(ref.id);
			} else if (ref.path) {
				const normPath = normalizeNotePath(ref.path);
				const normLower = normPath.toLowerCase();
				if (ref.space !== undefined) {
					const sp = resolveCallerSpace(caller, ref.space);
					found = readableNotes.find(
						(n) => n.space === sp && n.path.toLowerCase() === normLower,
					);
				} else {
					found = readableNotes.find((n) => n.path.toLowerCase() === normLower);
					if (!found) {
						const res = oxideIndex.resolveTarget({
							sourceSpace: "",
							sourcePath: "",
							targetRaw: ref.path,
							kind: "wikilink",
							scope,
						});
						if (res.found) found = readableById.get(res.note_id);
					}
				}
			}
			return {
				access,
				found,
				readableNotes,
				readableById,
				state,
				spaceNames,
				scope,
			};
		};

		const service: VaultService = {
			getRevision: () => revision,
			subscribeRevision: (listener) => {
				revisionListeners.add(listener);
				return () => {
					revisionListeners.delete(listener);
				};
			},

			async checkNote(caller, id, ctx) {
				const { found } = await resolveNoteRef(caller, { id }, ctx);
				return Boolean(found);
			},

			async overview(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableNotes, spaceNames, spaceKinds } = await filterReadable(
					access,
					state,
				);
				const { links, canvases } = state;

				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				if (requestedSpace) {
					if (!(await access.canReadSpace(requestedSpace))) {
						throw invalid("args", "You do not have access to this space");
					}
					if (!spaceNames.has(requestedSpace)) {
						const meta = await access.spaceMeta(requestedSpace);
						spaceNames.set(requestedSpace, meta.name);
						spaceKinds.set(requestedSpace, meta.kind);
					}
				}

				const { notes: slicedNotes } = selectSpaceSlice(
					readableNotes,
					links,
					requestedSpace,
					opts.includeConnected ?? true,
				);
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, links);

				// Build space list across all readable notes (always include Global).
				const spaceCounts = new Map<string, number>();
				spaceCounts.set("", 0);
				if (requestedSpace) spaceCounts.set(requestedSpace, 0);
				for (const note of readableNotes) {
					spaceCounts.set(note.space, (spaceCounts.get(note.space) ?? 0) + 1);
				}
				const spaces: SpaceInfo[] = [...spaceCounts.entries()]
					.map(([id, noteCount]) => ({
						id,
						name: spaceNames.get(id) ?? (id || "Global"),
						kind: spaceKinds.get(id) ?? (id ? "other" : "global"),
						noteCount,
					}))
					.sort((a, b) => {
						if (a.id === "") return -1;
						if (b.id === "") return 1;
						return b.noteCount - a.noteCount || a.name.localeCompare(b.name);
					});

				const tagCounts = new Map<string, number>();
				const typeCounts = new Map<string, number>();
				for (const note of slicedNotes) {
					const meta = state.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
					for (const tag of meta.tags) {
						tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
					}
					if (note.noteType) {
						typeCounts.set(
							note.noteType,
							(typeCounts.get(note.noteType) ?? 0) + 1,
						);
					}
				}

				const readableCanvases: CanvasSummary[] = [];
				for (const canvas of canvases) {
					if (!(await access.canReadSpace(canvas.space))) continue;
					if (requestedSpace !== undefined && canvas.space !== requestedSpace) {
						continue;
					}
					const meta = await access.spaceMeta(canvas.space);
					const nodes = safeJson<CanvasNode[]>(canvas.nodesJson, []);
					const edges = safeJson<CanvasEdge[]>(canvas.edgesJson, []);
					readableCanvases.push({
						id: canvas.id,
						space: canvas.space,
						spaceName: meta.name,
						name: canvas.name,
						nodeCount: nodes.length,
						edgeCount: edges.length,
						updatedAt: canvas.updatedAt,
						createdAt: canvas.createdAt,
					});
				}

				return {
					notes: slicedNotes.map((n) =>
						toSummary(n, state, spaceNames, outCount, backCount),
					),
					spaces,
					tags: [...tagCounts.entries()]
						.map(([tag, count]) => ({ tag, count }))
						.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
					types: [...typeCounts.entries()]
						.map(([noteType, count]) => ({ noteType, count }))
						.sort(
							(a, b) =>
								b.count - a.count || a.noteType.localeCompare(b.noteType),
						),
					canvases: readableCanvases,
				};
			},

			async getNote(caller, ref, ctx) {
				const { access, found, readableById, state, spaceNames } =
					await resolveNoteRef(caller, ref, ctx);
				if (!found) throw invalid("args", "Note not found");
				return hydrateDetail(found, access, readableById, state, spaceNames);
			},

			async getNoteByPath(caller, space, path, ctx) {
				const { access, found, readableById, state, spaceNames } =
					await resolveNoteRef(
						caller,
						{ ...(space !== undefined ? { space } : {}), path },
						ctx,
					);
				if (!found) return null;
				return hydrateDetail(found, access, readableById, state, spaceNames);
			},

			async saveNote(caller, input, ctx, authorOverride) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const space = resolveCallerSpace(caller, input.space);
				if (!(await access.canReadSpace(space))) {
					throw invalid("args", "You do not have access to this space");
				}
				const path = normalizeNotePath(input.path);
				const byteLen = Buffer.byteLength(input.content, "utf8");
				if (byteLen > MAX_NOTE_BYTES) {
					throw invalid("args", `Note exceeds ${MAX_NOTE_BYTES} bytes`);
				}
				const author = authorOverride || access.authorLabel();
				const now = epochNow();
				const spKey = spacePathKey(space, path);
				const meta = noteMetadata(path, input.content);

				let txResult: {
					row: NoteRow;
					rebuiltSources: string[];
					newLinks: LinkRow[];
				};
				try {
					txResult = await self.tx(async (tx) => {
						const allLive =
							stateCache && stateCache.revision === revision
								? stateCache.notes
								: await collectAll(tx.rows(notesTable, liveNotesQuery));
						let existing = input.id
							? allLive.find((n) => n.id === input.id)
							: undefined;
						if (input.id && !existing) {
							throw invalid("args", "Note no longer exists");
						}
						if (!existing && !input.createOnly) {
							existing = allLive.find((n) => n.spacePath === spKey);
						}
						if (existing && !(await access.canReadSpace(existing.space))) {
							throw invalid("args", "You do not have access to this note");
						}

						const collision = allLive.find(
							(n) => n.spacePath === spKey && n.id !== existing?.id,
						);
						if (collision) {
							throw invalid("args", `A note already exists at ${path}`);
						}

						const row: NoteRow = {
							id: existing?.id ?? uuidv7(),
							space,
							path,
							spacePath: spKey,
							title: meta.title,
							description: meta.description,
							noteType: meta.noteType,
							tagsJson: meta.tagsJson,
							aliasesJson: meta.aliasesJson,
							propertiesJson: meta.propertiesJson,
							content: input.content,
							pinned: input.pinned ?? existing?.pinned ?? false,
							createdBy: existing?.createdBy ?? author,
							updatedBy: author,
							createdAt: existing?.createdAt ?? now,
							updatedAt: now,
							deleted: false,
						};

						await tx.put(notesTable, row);
						const nextAll = [...allLive.filter((n) => n.id !== row.id), row];
						const { rebuiltSources, newLinks } = await reindexNoteLinksInTx(
							tx,
							new Set([row.id]),
							nextAll,
							[row],
							[],
						);
						return { row, rebuiltSources, newLinks };
					}, ctx);
				} catch (err) {
					invalidateCaches();
					throw err;
				}

				commitCacheDelta({
					upsertedNotes: [txResult.row],
					replacedLinkSources: txResult.rebuiltSources,
					newLinks: txResult.newLinks,
				});
				return service.getNote(caller, { id: txResult.row.id }, ctx);
			},

			async editNote(caller, ref, edits, ctx) {
				const existing = await service.getNote(caller, ref, ctx);
				let nextContent: string;
				try {
					nextContent = applyNoteEdits(existing.content, edits);
				} catch (err) {
					throw invalid(
						"args",
						err instanceof Error ? err.message : "Could not apply edits",
					);
				}
				return service.saveNote(
					caller,
					{
						id: existing.id,
						space: existing.space,
						path: existing.path,
						content: nextContent,
						pinned: existing.pinned,
					},
					ctx,
				);
			},

			async appendNote(caller, ref, text, ctx) {
				const existing = await service.getNote(caller, ref, ctx);
				const sep =
					existing.content && !existing.content.endsWith("\n") ? "\n" : "";
				return service.saveNote(
					caller,
					{
						id: existing.id,
						space: existing.space,
						path: existing.path,
						content: `${existing.content}${sep}${text}`,
						pinned: existing.pinned,
					},
					ctx,
				);
			},

			async renameNote(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const nextPath = normalizeNotePath(opts.path);
				const now = epochNow();
				const author = access.authorLabel();

				// Warm the index and compute caller space scope before rename so `oxideIndex.renameLinks`
				// only rewrites authorized notes whose wikilinks actually resolve to the renamed target.
				const state = await readAllState(ctx);
				const { scope } = await filterReadable(access, state);

				let txResult: {
					upsertedNotes: NoteRow[];
					rebuiltSources: string[];
					newLinks: LinkRow[];
				};
				try {
					txResult = await self.tx(async (tx) => {
						const allLive =
							stateCache && stateCache.revision === revision
								? stateCache.notes
								: await collectAll(tx.rows(notesTable, liveNotesQuery));
						const target = allLive.find((n) => n.id === opts.id);
						if (!target) throw invalid("args", "Note not found");
						if (!(await access.canReadSpace(target.space))) {
							throw invalid("args", "You do not have access to this note");
						}
						const nextSpace =
							opts.space !== undefined
								? resolveCallerSpace(caller, opts.space)
								: target.space;
						if (!(await access.canReadSpace(nextSpace))) {
							throw invalid(
								"args",
								"You do not have access to the target space",
							);
						}
						const nextKey = spacePathKey(nextSpace, nextPath);
						const clash = allLive.find(
							(n) => n.spacePath === nextKey && n.id !== target.id,
						);
						if (clash) {
							throw invalid("args", `A note already exists at ${nextPath}`);
						}

						const oldPath = target.path;
						const meta = noteMetadata(nextPath, target.content);
						const updatedTarget: NoteRow = {
							...target,
							space: nextSpace,
							path: nextPath,
							spacePath: nextKey,
							title: meta.title,
							description: meta.description,
							noteType: meta.noteType,
							tagsJson: meta.tagsJson,
							aliasesJson: meta.aliasesJson,
							propertiesJson: meta.propertiesJson,
							updatedBy: author,
							updatedAt: now,
						};
						await tx.put(notesTable, updatedTarget);

						const rewrittenById = new Map<string, string>();
						if (opts.updateLinks !== false && oldPath !== nextPath) {
							for (const rw of oxideIndex.renameLinks(
								target.id,
								oldPath,
								nextPath,
								scope,
							)) {
								if (rw.note_id !== target.id) {
									rewrittenById.set(rw.note_id, rw.content);
								}
							}
						}

						const touched = new Set<string>([target.id]);
						const upsertedNotes: NoteRow[] = [updatedTarget];
						const nextAll: NoteRow[] = [];

						for (const note of allLive) {
							if (note.id === target.id) {
								nextAll.push(updatedTarget);
								continue;
							}
							const rewritten = rewrittenById.get(note.id);
							if (
								rewritten !== undefined &&
								(await access.canReadSpace(note.space))
							) {
								const nextMeta = noteMetadata(note.path, rewritten);
								const updatedOther: NoteRow = {
									...note,
									content: rewritten,
									title: nextMeta.title,
									description: nextMeta.description,
									noteType: nextMeta.noteType,
									tagsJson: nextMeta.tagsJson,
									aliasesJson: nextMeta.aliasesJson,
									propertiesJson: nextMeta.propertiesJson,
									updatedAt: now,
								};
								await tx.put(notesTable, updatedOther);
								touched.add(note.id);
								upsertedNotes.push(updatedOther);
								nextAll.push(updatedOther);
								continue;
							}
							nextAll.push(note);
						}

						const { rebuiltSources, newLinks } = await reindexNoteLinksInTx(
							tx,
							touched,
							nextAll,
							upsertedNotes,
							[],
						);
						return { upsertedNotes, rebuiltSources, newLinks };
					}, ctx);
				} catch (err) {
					invalidateCaches();
					throw err;
				}

				commitCacheDelta({
					upsertedNotes: txResult.upsertedNotes,
					replacedLinkSources: txResult.rebuiltSources,
					newLinks: txResult.newLinks,
				});
				return service.getNote(caller, { id: opts.id }, ctx);
			},

			async deleteNote(caller, ref, ctx) {
				const { found } = await resolveNoteRef(caller, ref, ctx);
				if (!found) return false;
				const now = epochNow();
				let txResult: {
					deleted: boolean;
					rebuiltSources: string[];
					newLinks: LinkRow[];
				};
				try {
					txResult = await self.tx(async (tx) => {
						const allLive =
							stateCache && stateCache.revision === revision
								? stateCache.notes
								: await collectAll(tx.rows(notesTable, liveNotesQuery));
						const row = allLive.find((n) => n.id === found.id);
						if (!row) {
							return { deleted: false, rebuiltSources: [], newLinks: [] };
						}
						await tx.put(notesTable, { ...row, deleted: true, updatedAt: now });
						const remaining = allLive.filter((n) => n.id !== found.id);
						const { rebuiltSources, newLinks } = await reindexNoteLinksInTx(
							tx,
							new Set([found.id]),
							remaining,
							[],
							[found.id],
						);
						return { deleted: true, rebuiltSources, newLinks };
					}, ctx);
				} catch (err) {
					invalidateCaches();
					throw err;
				}
				if (txResult.deleted) {
					commitCacheDelta({
						removedNoteIds: [found.id],
						replacedLinkSources: txResult.rebuiltSources,
						newLinks: txResult.newLinks,
					});
				}
				return txResult.deleted;
			},

			async togglePin(caller, id, pinned, ctx) {
				const { access, found, readableNotes, state, spaceNames } =
					await resolveNoteRef(caller, { id }, ctx);
				if (!found) throw invalid("args", "Note not found");
				const now = epochNow();
				const updated: NoteRow = { ...found, pinned, updatedAt: now };
				try {
					await self.tx(async (tx) => {
						await tx.put(notesTable, updated);
					}, ctx);
				} catch (err) {
					invalidateCaches();
					throw err;
				}
				if (oxideSynced) {
					oxideIndex.upsertNote(
						toOxideNote(updated, knownSpaceNames, state.decodedMeta.get(id)),
					);
				}
				commitCacheDelta({ upsertedNotes: [updated] });
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, state.links);
				if (!spaceNames.has(updated.space)) {
					spaceNames.set(
						updated.space,
						(await access.spaceMeta(updated.space)).name,
					);
				}
				return toSummary(updated, state, spaceNames, outCount, backCount);
			},

			async openDaily(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const space = resolveCallerSpace(caller, opts.space);
				const folder = opts.folder?.trim()
					? normalizeDailyFolder(opts.folder)
					: await readDailyFolderForSpace(runtimeReg.value, access, space, ctx);
				const resolved = oxideResolveDaily(
					todayIsoLocal(),
					opts.date ?? "",
					folder,
				);
				if (!resolved.ok) {
					throw invalid(
						"args",
						'Unrecognized daily date. Use YYYY-MM-DD or a phrase like "today", "tomorrow", "next friday", or "in 3 days".',
					);
				}
				const date = resolved.date;
				const path = resolved.path;
				const existing = await service.getNoteByPath(caller, space, path, ctx);
				if (existing) {
					if (opts.append?.trim()) {
						return service.appendNote(
							caller,
							{ id: existing.id },
							opts.append,
							ctx,
						);
					}
					return existing;
				}
				const initial = defaultDailyTemplate(date);
				const content = opts.append?.trim()
					? `${initial.trimEnd()}\n${opts.append.trim()}\n`
					: initial;
				return service.saveNote(caller, { space, path, content }, ctx);
			},

			async search(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableNotes, readableById, spaceNames, scope } =
					await filterReadable(access, state);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				const hits = oxideIndex.search({
					query: opts.query,
					hasSpaceFilter: requestedSpace !== undefined,
					spaceFilter: requestedSpace ?? "",
					includeConnected: opts.includeConnected ?? true,
					tagFilter: opts.tag ?? "",
					typeFilter: opts.noteType ?? "",
					limit: opts.limit ?? 30,
					scope,
				});
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, state.links);
				const scored: SearchHit[] = [];
				for (const hit of hits) {
					const note = readableById.get(hit.note_id);
					if (!note) continue;
					scored.push({
						note: toSummary(note, state, spaceNames, outCount, backCount),
						excerpt: hit.excerpt,
						score: hit.score,
					});
				}
				scored.sort(
					(a, b) =>
						b.score - a.score ||
						Number(b.note.updatedAt) - Number(a.note.updatedAt),
				);
				return scored;
			},

			async graph(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { scope } = await filterReadable(access, state);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				if (requestedSpace && !(await access.canReadSpace(requestedSpace))) {
					throw invalid("args", "You do not have access to this space");
				}
				return mapOxideGraphOut(
					oxideIndex.buildGraph({
						hasSpaceFilter: requestedSpace !== undefined,
						spaceFilter: requestedSpace ?? "",
						includeConnected: opts.includeConnected ?? true,
						centerNoteId: opts.centerNoteId ?? "",
						depth: opts.depth ?? 1,
						includeGhosts: opts.includeGhosts ?? true,
						includeOrphans: opts.includeOrphans ?? true,
						tagFilter: opts.tag ?? "",
						typeFilter: opts.noteType ?? "",
						scope,
					}),
				);
			},

			async listCanvases(caller, space, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const requestedSpace =
					space !== undefined ? resolveCallerSpace(caller, space) : undefined;
				const { canvases } = await readAllState(ctx);
				const out: CanvasSummary[] = [];
				for (const row of canvases) {
					if (!(await access.canReadSpace(row.space))) continue;
					if (requestedSpace !== undefined && row.space !== requestedSpace) {
						continue;
					}
					const meta = await access.spaceMeta(row.space);
					out.push({
						id: row.id,
						space: row.space,
						spaceName: meta.name,
						name: row.name,
						nodeCount: safeJson<CanvasNode[]>(row.nodesJson, []).length,
						edgeCount: safeJson<CanvasEdge[]>(row.edgesJson, []).length,
						updatedAt: row.updatedAt,
						createdAt: row.createdAt,
					});
				}
				return out;
			},

			async getCanvas(caller, id, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const row = state.canvases.find((c) => c.id === id);
				if (!row || !(await access.canReadSpace(row.space))) {
					throw invalid("args", "Canvas not found");
				}
				const { readableNotes, readableById, spaceNames } =
					await filterReadable(access, state);
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, state.links);
				const nodes = safeJson<CanvasNode[]>(row.nodesJson, []);
				const edges = safeJson<CanvasEdge[]>(row.edgesJson, []);
				const viewport = safeJson<CanvasViewport>(
					row.viewportJson,
					DEFAULT_VIEWPORT,
				);
				const resolvedNotes: Record<string, NoteSummary> = {};
				for (const node of nodes) {
					if (node.kind === "note" && node.noteId) {
						const found = readableById.get(node.noteId);
						if (found) {
							resolvedNotes[found.id] = toSummary(
								found,
								state,
								spaceNames,
								outCount,
								backCount,
							);
						}
					}
				}
				const meta = await access.spaceMeta(row.space);
				return {
					id: row.id,
					space: row.space,
					spaceName: meta.name,
					name: row.name,
					nodes,
					edges,
					viewport,
					resolvedNotes,
					updatedAt: row.updatedAt,
					createdAt: row.createdAt,
				};
			},

			async saveCanvas(caller, input, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const space = resolveCallerSpace(caller, input.space);
				if (!(await access.canReadSpace(space))) {
					throw invalid("args", "You do not have access to this space");
				}
				const now = epochNow();
				const savedRow = await self.tx(async (tx) => {
					const existing = input.id
						? await tx.get(canvasesTable, { id: input.id })
						: undefined;
					if (existing && !existing.deleted) {
						if (!(await access.canReadSpace(existing.space))) {
							throw invalid("args", "You do not have access to this canvas");
						}
					}
					const row: CanvasRow = {
						id: existing && !existing.deleted ? existing.id : uuidv7(),
						space,
						name: input.name.trim() || "Untitled Canvas",
						nodesJson: JSON.stringify(input.nodes),
						edgesJson: JSON.stringify(input.edges),
						viewportJson: JSON.stringify(input.viewport ?? DEFAULT_VIEWPORT),
						createdAt: existing && !existing.deleted ? existing.createdAt : now,
						updatedAt: now,
						deleted: false,
					};
					await tx.put(canvasesTable, row);
					return row;
				}, ctx);

				commitCacheDelta({ upsertedCanvas: savedRow });
				return service.getCanvas(caller, savedRow.id, ctx);
			},

			async deleteCanvas(caller, id, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const now = epochNow();
				const deleted = await self.tx(async (tx) => {
					const existing = await tx.get(canvasesTable, { id });
					if (!existing || existing.deleted) return false;
					if (!(await access.canReadSpace(existing.space))) {
						throw invalid("args", "You do not have access to this canvas");
					}
					await tx.put(canvasesTable, {
						...existing,
						deleted: true,
						updatedAt: now,
					});
					return true;
				}, ctx);
				if (deleted) commitCacheDelta({ removedCanvasId: id });
				return deleted;
			},

			async importNotes(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const space = normalizeSpace(opts.space);
				if (!(await access.canReadSpace(space))) {
					throw invalid("args", "You do not have access to this space");
				}
				const overwrite = opts.overwrite ?? false;
				const author = access.authorLabel();
				const now = epochNow();
				let created = 0;
				let updated = 0;
				let skipped = 0;

				let txResult: {
					upsertedNotes: NoteRow[];
					rebuiltSources: string[];
					newLinks: LinkRow[];
				};
				try {
					txResult = await self.tx(async (tx) => {
						const allLive =
							stateCache && stateCache.revision === revision
								? stateCache.notes
								: await collectAll(tx.rows(notesTable, liveNotesQuery));
						const byKey = new Map(allLive.map((n) => [n.spacePath, n]));
						const touched = new Set<string>();
						const upsertedNotes: NoteRow[] = [];

						for (const file of opts.files) {
							const path = normalizeNotePath(file.path);
							if (Buffer.byteLength(file.content, "utf8") > MAX_NOTE_BYTES) {
								skipped += 1;
								continue;
							}
							const key = spacePathKey(space, path);
							const existing = byKey.get(key);
							if (existing && !overwrite) {
								skipped += 1;
								continue;
							}
							const meta = noteMetadata(path, file.content);
							const row: NoteRow = {
								id: existing?.id ?? uuidv7(),
								space,
								path,
								spacePath: key,
								title: meta.title,
								description: meta.description,
								noteType: meta.noteType,
								tagsJson: meta.tagsJson,
								aliasesJson: meta.aliasesJson,
								propertiesJson: meta.propertiesJson,
								content: file.content,
								pinned: existing?.pinned ?? false,
								createdBy: existing?.createdBy ?? author,
								updatedBy: author,
								createdAt: existing?.createdAt ?? now,
								updatedAt: now,
								deleted: false,
							};
							await tx.put(notesTable, row);
							byKey.set(key, row);
							touched.add(row.id);
							upsertedNotes.push(row);
							if (existing) updated += 1;
							else created += 1;
						}

						if (touched.size > 0) {
							const { rebuiltSources, newLinks } = await reindexNoteLinksInTx(
								tx,
								touched,
								[...byKey.values()],
								upsertedNotes,
								[],
							);
							return { upsertedNotes, rebuiltSources, newLinks };
						}
						return { upsertedNotes: [], rebuiltSources: [], newLinks: [] };
					}, ctx);
				} catch (err) {
					invalidateCaches();
					throw err;
				}

				if (created > 0 || updated > 0) {
					commitCacheDelta({
						upsertedNotes: txResult.upsertedNotes,
						replacedLinkSources: txResult.rebuiltSources,
						newLinks: txResult.newLinks,
					});
				}
				return { created, updated, skipped };
			},

			async exportNotes(caller, space, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					state,
				);
				const requestedSpace =
					space !== undefined ? normalizeSpace(space) : undefined;
				return readableNotes
					.filter(
						(n) => requestedSpace === undefined || n.space === requestedSpace,
					)
					.sort(
						(a, b) =>
							a.space.localeCompare(b.space) || a.path.localeCompare(b.path),
					)
					.map((n) => ({
						space: n.space,
						spaceName: spaceNames.get(n.space) ?? (n.space || "Global"),
						path: n.path,
						content: n.content,
						updatedAt: n.updatedAt,
					}));
			},

			async resolveTarget(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableNotes, readableById, spaceNames, scope } =
					await filterReadable(access, state);
				const fromNote = opts.fromNoteId
					? readableById.get(opts.fromNoteId)
					: undefined;
				const baseSpace = fromNote?.space ?? normalizeSpace(opts.space);
				const basePath = fromNote?.path ?? "";
				const res = oxideIndex.resolveTarget({
					sourceSpace: baseSpace,
					sourcePath: basePath,
					targetRaw: opts.targetRaw,
					kind: "wikilink",
					scope,
				});
				const found = res.found ? readableById.get(res.note_id) : undefined;
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, state.links);
				return {
					note: found
						? toSummary(found, state, spaceNames, outCount, backCount)
						: null,
					suggestedPath: normalizeNotePath(opts.targetRaw),
					suggestedSpace: baseSpace,
				};
			},

			async diagnose(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { scope } = await filterReadable(access, state);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				const items = oxideIndex.diagnose({
					noteId: opts.noteId ?? "",
					...(requestedSpace !== undefined && !opts.noteId
						? { spaceFilter: requestedSpace }
						: {}),
					scope,
				});
				return items.map((d) => ({
					noteId: d.note_id,
					notePath: d.note_path,
					noteTitle: d.note_title,
					line: d.line,
					kind: d.kind,
					targetRaw: d.target_raw,
					targetNoteId: d.target_note_id,
					message: d.message,
					usageCount: d.usage_count,
				}));
			},

			async unlinkedMentions(caller, noteId, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableById, scope } = await filterReadable(access, state);
				if (!readableById.has(noteId)) {
					return [];
				}
				return oxideIndex.unlinkedMentions(noteId, scope).map((m) => ({
					sourceId: m.source_id,
					sourceSpace: m.source_space,
					sourceSpaceName: m.source_space_name,
					sourcePath: m.source_path,
					sourceTitle: m.source_title,
					line: m.line,
					matchedText: m.matched_text,
					context: m.context,
				}));
			},

			async linkMention(caller, opts, ctx) {
				const [source, target] = await Promise.all([
					service.getNote(caller, { id: opts.sourceNoteId }, ctx),
					service.getNote(caller, { id: opts.targetNoteId }, ctx),
				]);
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { scope } = await filterReadable(access, state);

				const targetRef = resolveUnambiguousMentionTarget(
					oxideIndex,
					source,
					target,
					scope,
				);
				if (!targetRef) {
					throw invalid(
						"args",
						`No unambiguous wikilink resolves to "${target.path}" from "${source.path}"`,
					);
				}

				const res = oxideLinkMention(
					source.content,
					opts.line,
					opts.matchedText,
					targetRef,
				);
				if (!res.linked) return false;
				await service.saveNote(
					caller,
					{
						id: source.id,
						space: source.space,
						path: source.path,
						content: res.text,
						pinned: source.pinned,
					},
					ctx,
				);
				return true;
			},

			async complete(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableById, scope } = await filterReadable(access, state);
				const fromNote = opts.fromNoteId
					? readableById.get(opts.fromNoteId)
					: undefined;
				const sourceSpace =
					fromNote?.space ?? resolveCallerSpace(caller, opts.space);
				const dailyFolder = opts.dailyFolder?.trim()
					? normalizeDailyFolder(opts.dailyFolder)
					: await readDailyFolderForSpace(
							runtimeReg.value,
							access,
							sourceSpace,
							ctx,
						);
				return oxideIndex
					.complete({
						query: opts.query,
						mode: opts.mode ?? "link",
						fromNoteId: opts.fromNoteId ?? "",
						sourceSpace,
						today: todayIsoLocal(),
						dailyFolder,
						scope,
					})
					.map((item) => ({
						kind: item.kind,
						label: item.label,
						insertText: item.insert_text,
						detail: item.detail,
						noteId: item.note_id,
						spaceName: item.space_name,
						score: item.score,
					}));
			},

			async embed(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const state = await readAllState(ctx);
				const { readableById, scope } = await filterReadable(access, state);
				const fromNote = opts.fromNoteId
					? readableById.get(opts.fromNoteId)
					: undefined;
				const baseSpace =
					fromNote?.space ?? resolveCallerSpace(caller, opts.space);
				const basePath = fromNote?.path ?? "";
				const sub = opts.subpath ?? "";
				const subKind =
					opts.subpathKind ??
					(sub.startsWith("^") ? "block" : sub ? "heading" : "none");
				const cleanSub =
					subKind === "block" && sub.startsWith("^") ? sub.slice(1) : sub;
				const extracted = oxideIndex.extractEmbed({
					fromNoteId: opts.fromNoteId ?? "",
					sourceSpace: baseSpace,
					sourcePath: basePath,
					targetRaw: opts.targetRaw,
					subpath: cleanSub,
					subpathKind: subKind,
					scope,
				});
				return {
					found: extracted.found,
					noteId: extracted.note_id || null,
					title: extracted.title,
					path: extracted.path || null,
					spaceName: extracted.space_name || null,
					markdown: extracted.markdown,
				};
			},
		};

		self.onLive(async () => {
			deps.onReady(service);
		});

		return { revision: revisionOut };
	});
}
