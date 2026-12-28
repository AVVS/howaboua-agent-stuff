// VaultServiceHost: zero-SQLite native Roam adapter over Documents, Workspaces, Project .md files,
// and VaultCanvasKind Things, indexed in-memory by the Blood-compiled Oxide WASM engine.
import {
	callerKeyOf,
	int,
	invalid,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import type {
	Backlink,
	CanvasDetail,
	CanvasSummary,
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
	updateFrontmatter,
} from "../markdown.ts";
import {
	type OxideSpaceScope,
	OxideVaultIndex,
	oxideLinkMention,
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
	toRoamCaller,
	type VaultCaller,
	workspaceOfSession,
} from "./access.ts";
import { DEFAULT_CANVAS_VIEWPORT } from "./canvas-kind.ts";
import { normalizeDailyFolder, readDailyFolderForSpace } from "./kind.ts";
import {
	type DecodedNoteMeta,
	decodeNoteMeta,
	type LinkRow,
	mapOxideGraphOut,
	type NoteRow,
	selectSpaceSlice,
	toOxideNotes,
	toStoredLinks,
} from "./links.ts";
import {
	type CanvasRow,
	createCanvasThing,
	createDocumentNote,
	deleteCanvasThing,
	deleteDocumentNote,
	deleteProjectFile,
	type DiscoveredWorkspace,
	discoverSnapshot,
	getPiWorkspaceId,
	normalizeProjectRelPath,
	type ProjectFileCacheEntry,
	renameDocumentNote,
	renameProjectFile,
	resolveWorkspaceId,
	saveCanvasThing,
	spacePathKey,
	writeDocumentNote,
	writeProjectFile,
} from "./roam-source.ts";

const SNAPSHOT_TTL_MS = 5_000;
const MAX_CACHED_CALLERS = 16;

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
 * from `source` under the caller's readable scope.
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
		return candidate;
	}
	return undefined;
}

const UNRESTRICTED_SCOPE: OxideSpaceScope = {
	restrictSpaces: false,
	allowedSpaces: [],
};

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
		opts: { space?: string; includeConnected?: boolean; refresh?: boolean },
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

interface CallerSnapshot {
	readonly callerKey: string;
	readonly fetchedAt: number;
	readonly revision: number;
	readonly piId: string;
	workspaces: DiscoveredWorkspace[];
	workspaceMap: Map<string, DiscoveredWorkspace>;
	spaceNames: Map<string, string>;
	notes: NoteRow[];
	notesById: Map<string, NoteRow>;
	decodedMeta: Map<string, DecodedNoteMeta>;
	links: LinkRow[];
	linksBySource: Map<string, LinkRow[]>;
	linksByTarget: Map<string, LinkRow[]>;
	canvases: CanvasRow[];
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

function computeLinksWithOxide(
	oxideIndex: OxideVaultIndex,
	notes: readonly NoteRow[],
	spaceNames: ReadonlyMap<string, string>,
	decodedMeta: ReadonlyMap<string, DecodedNoteMeta>,
): LinkRow[] {
	oxideIndex.syncVault(toOxideNotes(notes, spaceNames, decodedMeta), []);
	if (notes.length === 0) return [];
	const resolvedBatch = oxideIndex.buildLinksBatch(notes.map((n) => n.id));
	const perSourceIdx = new Map<string, number>();
	const links: LinkRow[] = [];
	for (const r of resolvedBatch) {
		const idx = perSourceIdx.get(r.source_id) ?? 0;
		perSourceIdx.set(r.source_id, idx + 1);
		links.push({
			key: `${r.source_id}\t${idx}\t${r.target_raw.toLowerCase().slice(0, 120)}`,
			sourceId: r.source_id,
			targetRaw: r.target_raw,
			targetId: r.target_id,
			targetLabel: r.target_label,
			context: r.context,
		});
	}
	oxideIndex.setLinks(toStoredLinks(links));
	return links;
}

function linkCounts(links: readonly LinkRow[]) {
	const outCount = new Map<string, number>();
	const backCount = new Map<string, number>();
	for (const link of links) {
		outCount.set(link.sourceId, (outCount.get(link.sourceId) ?? 0) + 1);
		if (link.targetId) {
			backCount.set(link.targetId, (backCount.get(link.targetId) ?? 0) + 1);
		}
	}
	return { outCount, backCount };
}

export function serveVaultService(
	host: RoamFacetHost,
	deps: { onReady: (service: VaultService) => void },
) {
	host.serve(VaultServiceHost, (_params, self) => {
		const runtimeReg = self.registry(ServerRuntime);
		const machineKeepReg = self.registry(MachineConnections);

		// Persistent stateful Blood WASM index + short-TTL per-caller snapshot cache (zero SQLite).
		const oxideIndex = new OxideVaultIndex();
		const projectFileCache = new Map<string, ProjectFileCacheEntry>();
		const snapshots = new Map<string, CallerSnapshot>();
		let syncedCallerKey = "";
		let syncedRevision = -1;

		const revisionListeners = new Set<(rev: number) => void>();
		let revision = 0;
		const revisionW = self.writable(revision);
		const revisionOut = self.derive([revisionW], ([v]) => v);

		const bumpRevision = () => {
			revision += 1;
			revisionW.set(revision);
			for (const fn of revisionListeners) fn(revision);
		};

		const invalidateAll = () => {
			snapshots.clear();
			syncedCallerKey = "";
			syncedRevision = -1;
			bumpRevision();
		};

		const ensureOxideSynced = (snap: CallerSnapshot) => {
			if (
				syncedCallerKey === snap.callerKey &&
				syncedRevision === snap.revision
			) {
				return;
			}
			oxideIndex.syncVault(
				toOxideNotes(snap.notes, snap.spaceNames, snap.decodedMeta),
				toStoredLinks(snap.links),
			);
			syncedCallerKey = snap.callerKey;
			syncedRevision = snap.revision;
		};

		const getSnapshot = async (
			caller: VaultCaller,
			access: AccessChecker,
			ctx: RoamContext,
			forceRefresh = false,
		): Promise<CallerSnapshot> => {
			const cKey = callerKeyOf(toRoamCaller(caller));
			const cached = snapshots.get(cKey);
			const now = Date.now();
			if (
				!forceRefresh &&
				cached &&
				cached.revision === revision &&
				now - cached.fetchedAt < SNAPSHOT_TTL_MS
			) {
				ensureOxideSynced(cached);
				return cached;
			}

			const discovered = await discoverSnapshot(
				runtimeReg.value,
				machineKeepReg.value,
				access,
				projectFileCache,
				ctx,
			);
			const spaceNames = new Map<string, string>([["", "Global"]]);
			for (const ws of discovered.workspaces) {
				spaceNames.set(ws.space, ws.name);
			}
			const notesById = new Map<string, NoteRow>();
			const decodedMeta = new Map<string, DecodedNoteMeta>();
			for (const n of discovered.notes) {
				notesById.set(n.id, n);
				decodedMeta.set(n.id, decodeNoteMeta(n));
			}

			// Compute links live in Blood WASM over the caller's exact readable note set.
			const links = computeLinksWithOxide(
				oxideIndex,
				discovered.notes,
				spaceNames,
				decodedMeta,
			);
			const { linksBySource, linksByTarget } = indexLinkLists(links);

			const snap: CallerSnapshot = {
				callerKey: cKey,
				fetchedAt: Date.now(),
				revision,
				piId: discovered.piId,
				workspaces: discovered.workspaces,
				workspaceMap: discovered.workspaceMap,
				spaceNames,
				notes: discovered.notes,
				notesById,
				decodedMeta,
				links,
				linksBySource,
				linksByTarget,
				canvases: discovered.canvases,
			};

			if (snapshots.size >= MAX_CACHED_CALLERS && !snapshots.has(cKey)) {
				const oldest = snapshots.keys().next().value;
				if (oldest !== undefined) snapshots.delete(oldest);
			}
			snapshots.set(cKey, snap);
			syncedCallerKey = cKey;
			syncedRevision = snap.revision;
			return snap;
		};

		const toSummary = (
			note: NoteRow,
			snap: CallerSnapshot,
			outCount: ReadonlyMap<string, number>,
			backCount: ReadonlyMap<string, number>,
		): NoteSummary => {
			const meta = snap.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
			return {
				id: note.id,
				space: note.space,
				spaceName: snap.spaceNames.get(note.space) ?? (note.space || "Global"),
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
				source: note.source,
			};
		};

		const hydrateDetail = (note: NoteRow, snap: CallerSnapshot): NoteDetail => {
			const outgoing: OutgoingLink[] = [];
			const backlinks: Backlink[] = [];

			for (const link of snap.linksBySource.get(note.id) ?? []) {
				const target = link.targetId
					? snap.notesById.get(link.targetId)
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

			for (const link of snap.linksByTarget.get(note.id) ?? []) {
				const source = snap.notesById.get(link.sourceId);
				if (source) {
					backlinks.push({
						sourceId: source.id,
						sourceSpace: source.space,
						sourceSpaceName:
							snap.spaceNames.get(source.space) ?? (source.space || "Global"),
						sourcePath: source.path,
						sourceTitle: source.title,
						sourceType: source.noteType,
						context: link.context,
					});
				}
			}

			const meta = snap.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
			return {
				id: note.id,
				space: note.space,
				spaceName: snap.spaceNames.get(note.space) ?? (note.space || "Global"),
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
				source: note.source,
			};
		};

		const resolveNoteRef = async (
			caller: VaultCaller,
			ref: { id?: string; space?: string; path?: string },
			ctx: RoamContext,
		) => {
			const access = new AccessChecker(caller, runtimeReg.value, ctx);
			const snap = await getSnapshot(caller, access, ctx);

			let found: NoteRow | undefined;
			if (ref.id) {
				found = snap.notesById.get(ref.id);
			} else if (ref.path) {
				const normPath = normalizeNotePath(ref.path);
				const normLower = normPath.toLowerCase();
				if (ref.space !== undefined) {
					const sp = resolveCallerSpace(caller, ref.space);
					found = snap.notes.find(
						(n) => n.space === sp && n.path.toLowerCase() === normLower,
					);
				} else {
					found = snap.notes.find((n) => n.path.toLowerCase() === normLower);
					if (!found) {
						const res = oxideIndex.resolveTarget({
							sourceSpace: "",
							sourcePath: "",
							targetRaw: ref.path,
							kind: "wikilink",
							scope: UNRESTRICTED_SCOPE,
						});
						if (res.found) found = snap.notesById.get(res.note_id);
					}
				}
			}
			return { access, found, snap };
		};

		const writeNoteContent = async (
			access: AccessChecker,
			existing: NoteRow,
			content: string,
			ctx: RoamContext,
		): Promise<NoteRow> => {
			if (existing.source === "file") {
				return writeProjectFile(
					runtimeReg.value,
					machineKeepReg.value,
					access,
					existing.workspaceId,
					existing.space,
					existing.path,
					content,
					false,
					projectFileCache,
					ctx,
				);
			}
			return writeDocumentNote(
				runtimeReg.value,
				access,
				existing,
				content,
				ctx,
			);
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
				const snap = await getSnapshot(
					caller,
					access,
					ctx,
					Boolean(opts.refresh),
				);

				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				if (requestedSpace && !(await access.canReadSpace(requestedSpace))) {
					throw invalid("args", "You do not have access to this space");
				}

				const { notes: slicedNotes } = selectSpaceSlice(
					snap.notes,
					snap.links,
					requestedSpace,
					opts.includeConnected ?? true,
				);
				const { outCount, backCount } = linkCounts(snap.links);

				// Include ALL readable discovered Roam workspaces (even empty Projects, Bots, Sessions).
				const spaceCounts = new Map<string, number>();
				for (const ws of snap.workspaces) {
					spaceCounts.set(ws.space, 0);
				}
				if (requestedSpace && !spaceCounts.has(requestedSpace)) {
					spaceCounts.set(requestedSpace, 0);
				}
				for (const note of snap.notes) {
					spaceCounts.set(note.space, (spaceCounts.get(note.space) ?? 0) + 1);
				}
				const spaces: SpaceInfo[] = [...spaceCounts.entries()]
					.map(([id, noteCount]) => {
						const ws = snap.workspaceMap.get(id);
						return {
							id,
							name: ws?.name ?? (id || "Global"),
							kind: ws?.kind ?? (id ? "other" : "global"),
							noteCount,
						};
					})
					.sort((a, b) => {
						if (a.id === "") return -1;
						if (b.id === "") return 1;
						return b.noteCount - a.noteCount || a.name.localeCompare(b.name);
					});

				const tagCounts = new Map<string, number>();
				const typeCounts = new Map<string, number>();
				for (const note of slicedNotes) {
					const meta = snap.decodedMeta.get(note.id) ?? decodeNoteMeta(note);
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

				const canvases: CanvasSummary[] = snap.canvases
					.filter(
						(c) => requestedSpace === undefined || c.space === requestedSpace,
					)
					.map((c) => ({
						id: c.id,
						space: c.space,
						spaceName: snap.spaceNames.get(c.space) ?? (c.space || "Global"),
						name: c.name,
						nodeCount: c.nodes.length,
						edgeCount: c.edges.length,
						updatedAt: c.updatedAt,
						createdAt: c.createdAt,
					}));

				return {
					notes: slicedNotes.map((n) =>
						toSummary(n, snap, outCount, backCount),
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
					canvases,
				};
			},

			async getNote(caller, ref, ctx) {
				const { found, snap } = await resolveNoteRef(caller, ref, ctx);
				if (!found) throw invalid("args", "Note not found");
				return hydrateDetail(found, snap);
			},

			async getNoteByPath(caller, space, path, ctx) {
				const { found, snap } = await resolveNoteRef(
					caller,
					{ ...(space !== undefined ? { space } : {}), path },
					ctx,
				);
				if (!found) return null;
				return hydrateDetail(found, snap);
			},

			async saveNote(caller, input, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const space = resolveCallerSpace(caller, input.space);
				if (!(await access.canReadSpace(space))) {
					throw invalid("args", "You do not have access to this space");
				}
				const byteLen = Buffer.byteLength(input.content, "utf8");
				if (byteLen > MAX_NOTE_BYTES) {
					throw invalid("args", `Note exceeds ${MAX_NOTE_BYTES} bytes`);
				}

				let content = input.content;
				let saved: NoteRow;
				if (input.id) {
					const existing = snap.notesById.get(input.id);
					if (!existing) {
						// Preserve stale-ID resurrection guard (commit 2b6de843).
						throw invalid("args", "Note no longer exists");
					}
					if (input.pinned !== undefined && input.pinned !== existing.pinned) {
						content = updateFrontmatter(content, {
							pinned: input.pinned ? "true" : null,
						});
					}
					saved = await writeNoteContent(access, existing, content, ctx);
				} else {
					const targetPath =
						input.source === "file"
							? normalizeProjectRelPath(input.path)
							: normalizeNotePath(input.path);
					const spKey = spacePathKey(space, targetPath);
					const existingByPath = snap.notes.find(
						(n) =>
							n.spacePath === spKey &&
							(!input.source || n.source === input.source),
					);
					if (
						input.pinned !== undefined &&
						input.pinned !== (existingByPath?.pinned ?? false)
					) {
						content = updateFrontmatter(content, {
							pinned: input.pinned ? "true" : null,
						});
					}
					if (existingByPath) {
						if (input.createOnly) {
							throw invalid("args", `A note already exists at ${targetPath}`);
						}
						saved = await writeNoteContent(
							access,
							existingByPath,
							content,
							ctx,
						);
					} else {
						const piId =
							(snap.piId as (typeof snap.workspaces)[number]["workspaceId"]) ||
							(await getPiWorkspaceId(runtimeReg.value, ctx));
						const wsId = resolveWorkspaceId(space, piId);
						if (input.source === "file") {
							saved = await writeProjectFile(
								runtimeReg.value,
								machineKeepReg.value,
								access,
								wsId,
								space,
								targetPath,
								content,
								Boolean(input.createOnly),
								projectFileCache,
								ctx,
							);
						} else {
							saved = await createDocumentNote(
								runtimeReg.value,
								access,
								wsId,
								space,
								targetPath,
								content,
								ctx,
							);
						}
					}
				}

				invalidateAll();
				const freshSnap = await getSnapshot(caller, access, ctx, true);
				const hydrated = freshSnap.notesById.get(saved.id) ?? saved;
				return hydrateDetail(hydrated, freshSnap);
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
					},
					ctx,
				);
			},

			async renameNote(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const target = snap.notesById.get(opts.id);
				if (!target) throw invalid("args", "Note not found");

				const nextPath =
					target.source === "file"
						? normalizeProjectRelPath(opts.path)
						: normalizeNotePath(opts.path);
				const nextSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: target.space;
				if (nextSpace !== target.space) {
					throw invalid(
						"args",
						"Moving notes across Roam workspaces is not supported directly",
					);
				}

				const nextKey = spacePathKey(nextSpace, nextPath);
				const clash = snap.notes.find(
					(n) =>
						n.spacePath === nextKey &&
						n.id !== target.id &&
						n.source === target.source,
				);
				if (clash) {
					throw invalid("args", `A note already exists at ${nextPath}`);
				}

				const oldPath = target.path;
				const renamed =
					target.source === "file"
						? await renameProjectFile(
								runtimeReg.value,
								machineKeepReg.value,
								access,
								target,
								nextPath,
								projectFileCache,
								ctx,
							)
						: await renameDocumentNote(
								runtimeReg.value,
								access,
								target,
								nextPath,
								ctx,
							);

				if (opts.updateLinks !== false && oldPath !== nextPath) {
					ensureOxideSynced(snap);
					const rewrites = oxideIndex.renameLinks(
						target.id,
						oldPath,
						nextPath,
						UNRESTRICTED_SCOPE,
					);
					for (const rw of rewrites) {
						if (rw.note_id === target.id) continue;
						const other = snap.notesById.get(rw.note_id);
						if (!other) continue;
						try {
							await writeNoteContent(access, other, rw.content, ctx);
						} catch {
							// Skip read-only notes during automatic wikilink rewrite.
						}
					}
				}

				invalidateAll();
				const freshSnap = await getSnapshot(caller, access, ctx, true);
				const hydrated = freshSnap.notesById.get(renamed.id) ?? renamed;
				return hydrateDetail(hydrated, freshSnap);
			},

			async deleteNote(caller, ref, ctx) {
				const { access, found } = await resolveNoteRef(caller, ref, ctx);
				if (!found) return false;
				if (found.source === "file") {
					await deleteProjectFile(
						runtimeReg.value,
						machineKeepReg.value,
						access,
						found,
						projectFileCache,
						ctx,
					);
				} else {
					await deleteDocumentNote(runtimeReg.value, access, found, ctx);
				}
				invalidateAll();
				return true;
			},

			async togglePin(caller, id, pinned, ctx) {
				const { access, found } = await resolveNoteRef(caller, { id }, ctx);
				if (!found) throw invalid("args", "Note not found");
				const nextContent = updateFrontmatter(found.content, {
					pinned: pinned ? "true" : null,
				});
				await writeNoteContent(access, found, nextContent, ctx);
				invalidateAll();
				const freshSnap = await getSnapshot(caller, access, ctx, true);
				const updated = freshSnap.notesById.get(id);
				if (!updated) throw invalid("args", "Note not found");
				const { outCount, backCount } = linkCounts(freshSnap.links);
				return toSummary(updated, freshSnap, outCount, backCount);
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
				const existing = await service.getNoteByPath(
					caller,
					space,
					resolved.path,
					ctx,
				);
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
				const initial = defaultDailyTemplate(resolved.date);
				const content = opts.append?.trim()
					? `${initial.trimEnd()}\n${opts.append.trim()}\n`
					: initial;
				return service.saveNote(
					caller,
					{ space, path: resolved.path, content, source: "document" },
					ctx,
				);
			},

			async search(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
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
					scope: UNRESTRICTED_SCOPE,
				});
				const { outCount, backCount } = linkCounts(snap.links);
				const scored: SearchHit[] = [];
				for (const hit of hits) {
					const note = snap.notesById.get(hit.note_id);
					if (!note) continue;
					scored.push({
						note: toSummary(note, snap, outCount, backCount),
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
				await getSnapshot(caller, access, ctx);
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
						scope: UNRESTRICTED_SCOPE,
					}),
				);
			},

			async listCanvases(caller, space, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const requestedSpace =
					space !== undefined ? resolveCallerSpace(caller, space) : undefined;
				const snap = await getSnapshot(caller, access, ctx);
				return snap.canvases
					.filter(
						(c) => requestedSpace === undefined || c.space === requestedSpace,
					)
					.map((c) => ({
						id: c.id,
						space: c.space,
						spaceName: snap.spaceNames.get(c.space) ?? (c.space || "Global"),
						name: c.name,
						nodeCount: c.nodes.length,
						edgeCount: c.edges.length,
						updatedAt: c.updatedAt,
						createdAt: c.createdAt,
					}));
			},

			async getCanvas(caller, id, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const row = snap.canvases.find((c) => c.id === id);
				if (!row) throw invalid("args", "Canvas not found");
				const { outCount, backCount } = linkCounts(snap.links);
				const resolvedNotes: Record<string, NoteSummary> = {};
				for (const node of row.nodes) {
					if (node.kind === "note" && node.noteId) {
						const found = snap.notesById.get(node.noteId);
						if (found) {
							resolvedNotes[found.id] = toSummary(
								found,
								snap,
								outCount,
								backCount,
							);
						}
					}
				}
				return {
					id: row.id,
					space: row.space,
					spaceName: snap.spaceNames.get(row.space) ?? (row.space || "Global"),
					name: row.name,
					nodes: row.nodes,
					edges: row.edges,
					viewport: row.viewport,
					resolvedNotes,
					updatedAt: row.updatedAt,
					createdAt: row.createdAt,
				};
			},

			async saveCanvas(caller, input, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const viewport = input.viewport ?? DEFAULT_CANVAS_VIEWPORT;
				let saved: CanvasRow;
				if (input.id) {
					const existing = snap.canvases.find((c) => c.id === input.id);
					if (!existing) {
						throw invalid("args", "Canvas no longer exists");
					}
					saved = await saveCanvasThing(
						runtimeReg.value,
						access,
						existing,
						input.name,
						[...input.nodes],
						[...input.edges],
						viewport,
						ctx,
					);
				} else {
					const space = resolveCallerSpace(caller, input.space);
					if (!(await access.canReadSpace(space))) {
						throw invalid("args", "You do not have access to this space");
					}
					const piId =
						(snap.piId as (typeof snap.workspaces)[number]["workspaceId"]) ||
						(await getPiWorkspaceId(runtimeReg.value, ctx));
					const wsId = resolveWorkspaceId(space, piId);
					saved = await createCanvasThing(
						runtimeReg.value,
						access,
						wsId,
						space,
						input.name,
						[...input.nodes],
						[...input.edges],
						viewport,
						ctx,
					);
				}

				invalidateAll();
				return service.getCanvas(caller, saved.id, ctx);
			},

			async deleteCanvas(caller, id, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const existing = snap.canvases.find((c) => c.id === id);
				if (!existing) return false;
				await deleteCanvasThing(runtimeReg.value, access, existing, ctx);
				invalidateAll();
				return true;
			},

			async importNotes(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const space = normalizeSpace(opts.space);
				if (!(await access.canReadSpace(space))) {
					throw invalid("args", "You do not have access to this space");
				}
				const overwrite = opts.overwrite ?? false;
				const piId =
					(snap.piId as (typeof snap.workspaces)[number]["workspaceId"]) ||
					(await getPiWorkspaceId(runtimeReg.value, ctx));
				const wsId = resolveWorkspaceId(space, piId);

				let created = 0;
				let updated = 0;
				let skipped = 0;

				for (const file of opts.files) {
					const path = normalizeNotePath(file.path);
					if (Buffer.byteLength(file.content, "utf8") > MAX_NOTE_BYTES) {
						skipped += 1;
						continue;
					}
					const key = spacePathKey(space, path);
					const existing = snap.notes.find(
						(n) => n.spacePath === key && n.source === "document",
					);
					if (existing && !overwrite) {
						skipped += 1;
						continue;
					}
					if (existing) {
						await writeDocumentNote(
							runtimeReg.value,
							access,
							existing,
							file.content,
							ctx,
						);
						updated += 1;
					} else {
						await createDocumentNote(
							runtimeReg.value,
							access,
							wsId,
							space,
							path,
							file.content,
							ctx,
						);
						created += 1;
					}
				}

				if (created > 0 || updated > 0) invalidateAll();
				return { created, updated, skipped };
			},

			async exportNotes(caller, space, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const requestedSpace =
					space !== undefined ? normalizeSpace(space) : undefined;
				return snap.notes
					.filter(
						(n) => requestedSpace === undefined || n.space === requestedSpace,
					)
					.sort(
						(a, b) =>
							a.space.localeCompare(b.space) || a.path.localeCompare(b.path),
					)
					.map((n) => ({
						space: n.space,
						spaceName: snap.spaceNames.get(n.space) ?? (n.space || "Global"),
						path: n.path,
						content: n.content,
						updatedAt: n.updatedAt,
					}));
			},

			async resolveTarget(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const fromNote = opts.fromNoteId
					? snap.notesById.get(opts.fromNoteId)
					: undefined;
				const baseSpace = fromNote?.space ?? normalizeSpace(opts.space);
				const basePath = fromNote?.path ?? "";
				const res = oxideIndex.resolveTarget({
					sourceSpace: baseSpace,
					sourcePath: basePath,
					targetRaw: opts.targetRaw,
					kind: "wikilink",
					scope: UNRESTRICTED_SCOPE,
				});
				const found = res.found ? snap.notesById.get(res.note_id) : undefined;
				const { outCount, backCount } = linkCounts(snap.links);
				return {
					note: found ? toSummary(found, snap, outCount, backCount) : null,
					suggestedPath: normalizeNotePath(opts.targetRaw),
					suggestedSpace: baseSpace,
				};
			},

			async diagnose(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				await getSnapshot(caller, access, ctx);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				const items = oxideIndex.diagnose({
					noteId: opts.noteId ?? "",
					...(requestedSpace !== undefined && !opts.noteId
						? { spaceFilter: requestedSpace }
						: {}),
					scope: UNRESTRICTED_SCOPE,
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
				const snap = await getSnapshot(caller, access, ctx);
				if (!snap.notesById.has(noteId)) return [];
				return oxideIndex
					.unlinkedMentions(noteId, UNRESTRICTED_SCOPE)
					.map((m) => ({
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
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const source = snap.notesById.get(opts.sourceNoteId);
				const target = snap.notesById.get(opts.targetNoteId);
				if (!source || !target) throw invalid("args", "Note not found");

				const targetRef = resolveUnambiguousMentionTarget(
					oxideIndex,
					source,
					target,
					UNRESTRICTED_SCOPE,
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
				await writeNoteContent(access, source, res.text, ctx);
				invalidateAll();
				return true;
			},

			async complete(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const snap = await getSnapshot(caller, access, ctx);
				const fromNote = opts.fromNoteId
					? snap.notesById.get(opts.fromNoteId)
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
						scope: UNRESTRICTED_SCOPE,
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
				const snap = await getSnapshot(caller, access, ctx);
				const fromNote = opts.fromNoteId
					? snap.notesById.get(opts.fromNoteId)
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
					scope: UNRESTRICTED_SCOPE,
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
