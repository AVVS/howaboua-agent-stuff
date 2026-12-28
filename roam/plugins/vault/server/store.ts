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
	buildExcerpt,
	defaultDailyTemplate,
	normalizeNotePath,
	stemOfPath,
} from "../markdown.ts";
import {
	oxideBuildLinks,
	oxideComplete,
	oxideDiagnose,
	oxideExtractEmbed,
	oxideLinkMention,
	oxideParseNote,
	oxideResolveDaily,
	oxideRewriteLinks,
	oxideUnlinkedMentions,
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
import {
	buildGraphData,
	type LinkRow,
	type NoteRow,
	resolveLinkTarget,
	safeJson,
	selectSpaceSlice,
	toOxideNotes,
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
	return `${space}\0${path.toLowerCase()}`;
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

function buildLinksForNote(
	note: NoteRow,
	allNotes: readonly NoteRow[],
): LinkRow[] {
	const resolved = oxideBuildLinks(note.id, toOxideNotes(allNotes));
	return resolved.map((r, i) => ({
		key: `${note.id}\0${i}\0${r.target_raw.toLowerCase().slice(0, 120)}`,
		sourceId: note.id,
		targetRaw: r.target_raw,
		targetId: r.target_id,
		targetLabel: r.target_label,
		context: r.context,
	}));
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

		const revisionListeners = new Set<(rev: number) => void>();
		let revision = 0;
		const revisionW = self.writable(revision);
		const revisionOut = self.derive([revisionW], ([v]) => v);

		const bumpRevision = () => {
			revision += 1;
			revisionW.set(revision);
			for (const fn of revisionListeners) fn(revision);
		};

		const readAllState = (ctx: RoamContext) =>
			self.tx(async (tx) => {
				const [notes, links, canvases] = await Promise.all([
					collectAll(tx.rows(notesTable, liveNotesQuery)),
					collectAll(tx.rows(linksTable, allLinksQuery)),
					collectAll(tx.rows(canvasesTable, liveCanvasesQuery)),
				]);
				return { notes, links, canvases };
			}, ctx);

		const filterReadable = async (
			access: AccessChecker,
			notes: readonly NoteRow[],
		): Promise<{
			readableNotes: NoteRow[];
			spaceNames: Map<string, string>;
			spaceKinds: Map<string, SpaceInfo["kind"]>;
		}> => {
			const distinctSpaces = [...new Set(notes.map((n) => n.space))];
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
			const readableNotes = notes.filter((n) => allowed.has(n.space));
			return { readableNotes, spaceNames, spaceKinds };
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
			spaceNames: ReadonlyMap<string, string>,
			outCount: ReadonlyMap<string, number>,
			backCount: ReadonlyMap<string, number>,
		): NoteSummary => ({
			id: note.id,
			space: note.space,
			spaceName: spaceNames.get(note.space) ?? (note.space || "Global"),
			path: note.path,
			title: note.title,
			description: note.description,
			noteType: note.noteType,
			tags: safeJson<string[]>(note.tagsJson, []),
			aliases: safeJson<string[]>(note.aliasesJson, []),
			pinned: note.pinned,
			outLinkCount: outCount.get(note.id) ?? 0,
			backlinkCount: backCount.get(note.id) ?? 0,
			updatedAt: note.updatedAt,
			createdAt: note.createdAt,
			updatedBy: note.updatedBy,
		});

		const hydrateDetail = async (
			note: NoteRow,
			access: AccessChecker,
			readableNotes: readonly NoteRow[],
			allLinks: readonly LinkRow[],
			spaceNames: ReadonlyMap<string, string>,
		): Promise<NoteDetail> => {
			const readableById = new Map(readableNotes.map((n) => [n.id, n]));
			const spaceMeta = await access.spaceMeta(note.space);
			const outgoing: OutgoingLink[] = [];
			const backlinks: Backlink[] = [];

			for (const link of allLinks) {
				if (link.sourceId === note.id) {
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
				if (link.targetId === note.id) {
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
			}

			return {
				id: note.id,
				space: note.space,
				spaceName: spaceNames.get(note.space) ?? spaceMeta.name,
				path: note.path,
				title: note.title,
				description: note.description,
				noteType: note.noteType,
				tags: safeJson<string[]>(note.tagsJson, []),
				aliases: safeJson<string[]>(note.aliasesJson, []),
				properties: safeJson<Record<string, string>>(note.propertiesJson, {}),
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
		) => {
			const byId = new Map(allNotes.map((n) => [n.id, n]));
			const existingLinks = await collectAll(
				tx.rows(linksTable, allLinksQuery),
			);

			// Also re-resolve any unresolved links or links pointing to a modified/deleted note.
			const notesToRebuild = new Set<string>(targetNoteIds);
			for (const link of existingLinks) {
				if (
					link.targetId === "" ||
					targetNoteIds.has(link.targetId) ||
					targetNoteIds.has(link.sourceId)
				) {
					notesToRebuild.add(link.sourceId);
				}
			}

			for (const link of existingLinks) {
				if (notesToRebuild.has(link.sourceId)) {
					await tx.delete(linksTable, { key: link.key });
				}
			}

			for (const noteId of notesToRebuild) {
				const note = byId.get(noteId);
				if (!note || note.deleted) continue;
				const nextLinks = buildLinksForNote(note, allNotes);
				for (const row of nextLinks) {
					await tx.put(linksTable, row);
				}
			}
		};

		const resolveNoteRef = async (
			caller: VaultCaller,
			ref: { id?: string; space?: string; path?: string },
			ctx: RoamContext,
		) => {
			const access = new AccessChecker(caller, runtimeReg.value, ctx);
			const { notes, links } = await readAllState(ctx);
			const { readableNotes, spaceNames } = await filterReadable(access, notes);

			let found: NoteRow | undefined;
			if (ref.id) {
				found = readableNotes.find((n) => n.id === ref.id);
			} else if (ref.path) {
				const normPath = normalizeNotePath(ref.path);
				if (ref.space !== undefined) {
					const sp = resolveCallerSpace(caller, ref.space);
					found = readableNotes.find(
						(n) =>
							n.space === sp && n.path.toLowerCase() === normPath.toLowerCase(),
					);
				} else {
					found =
						readableNotes.find(
							(n) => n.path.toLowerCase() === normPath.toLowerCase(),
						) ?? resolveLinkTarget("", "", ref.path, readableNotes, "wikilink");
				}
			}
			return { access, found, readableNotes, links, spaceNames };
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
				const { notes, links, canvases } = await readAllState(ctx);
				const { readableNotes, spaceNames, spaceKinds } = await filterReadable(
					access,
					notes,
				);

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
					for (const tag of safeJson<string[]>(note.tagsJson, [])) {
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
						toSummary(n, spaceNames, outCount, backCount),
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
				const { access, found, readableNotes, links, spaceNames } =
					await resolveNoteRef(caller, ref, ctx);
				if (!found) throw invalid("args", "Note not found");
				return hydrateDetail(found, access, readableNotes, links, spaceNames);
			},

			async getNoteByPath(caller, space, path, ctx) {
				const { access, found, readableNotes, links, spaceNames } =
					await resolveNoteRef(
						caller,
						{ ...(space !== undefined ? { space } : {}), path },
						ctx,
					);
				if (!found) return null;
				return hydrateDetail(found, access, readableNotes, links, spaceNames);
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

				const savedId = await self.tx(async (tx) => {
					const allLive = await collectAll(tx.rows(notesTable, liveNotesQuery));
					let existing = input.id
						? allLive.find((n) => n.id === input.id)
						: undefined;
					if (!existing) {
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
					await reindexNoteLinksInTx(tx, new Set([row.id]), nextAll);
					return row.id;
				}, ctx);

				bumpRevision();
				return service.getNote(caller, { id: savedId }, ctx);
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

				await self.tx(async (tx) => {
					const allLive = await collectAll(tx.rows(notesTable, liveNotesQuery));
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
						throw invalid("args", "You do not have access to the target space");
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

					const touched = new Set<string>([target.id]);
					const nextAll: NoteRow[] = [];

					for (const note of allLive) {
						if (note.id === target.id) {
							nextAll.push(updatedTarget);
							continue;
						}
						if (opts.updateLinks !== false && oldPath !== nextPath) {
							const rewritten = oxideRewriteLinks(
								note.content,
								oldPath,
								nextPath,
							);
							if (rewritten !== note.content) {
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
								nextAll.push(updatedOther);
								continue;
							}
						}
						nextAll.push(note);
					}

					await reindexNoteLinksInTx(tx, touched, nextAll);
				}, ctx);

				bumpRevision();
				return service.getNote(caller, { id: opts.id }, ctx);
			},

			async deleteNote(caller, ref, ctx) {
				const { found } = await resolveNoteRef(caller, ref, ctx);
				if (!found) return false;
				const now = epochNow();
				await self.tx(async (tx) => {
					const allLive = await collectAll(tx.rows(notesTable, liveNotesQuery));
					const row = allLive.find((n) => n.id === found.id);
					if (!row) return;
					await tx.put(notesTable, { ...row, deleted: true, updatedAt: now });
					const remaining = allLive.filter((n) => n.id !== found.id);
					await reindexNoteLinksInTx(tx, new Set([found.id]), remaining);
				}, ctx);
				bumpRevision();
				return true;
			},

			async togglePin(caller, id, pinned, ctx) {
				const { access, found, readableNotes, links, spaceNames } =
					await resolveNoteRef(caller, { id }, ctx);
				if (!found) throw invalid("args", "Note not found");
				const now = epochNow();
				const updated: NoteRow = { ...found, pinned, updatedAt: now };
				await self.tx(async (tx) => {
					await tx.put(notesTable, updated);
				}, ctx);
				bumpRevision();
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, links);
				if (!spaceNames.has(updated.space)) {
					spaceNames.set(
						updated.space,
						(await access.spaceMeta(updated.space)).name,
					);
				}
				return toSummary(updated, spaceNames, outCount, backCount);
			},

			async openDaily(caller, opts, ctx) {
				const folder = opts.folder?.trim() || "daily";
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
				const space = resolveCallerSpace(caller, opts.space);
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
				const { notes, links } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				const { notes: candidateNotes } = selectSpaceSlice(
					readableNotes,
					links,
					requestedSpace,
					opts.includeConnected ?? true,
				);

				const q = opts.query.trim().toLowerCase();
				const words = q ? q.split(/\s+/).filter(Boolean) : [];
				const tagFilter = opts.tag?.trim().toLowerCase();
				const typeFilter = opts.noteType?.trim().toLowerCase();
				const limit = opts.limit ?? 30;
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, links);

				const scored: SearchHit[] = [];
				for (const note of candidateNotes) {
					const tags = safeJson<string[]>(note.tagsJson, []);
					const aliases = safeJson<string[]>(note.aliasesJson, []);
					if (typeFilter && note.noteType.toLowerCase() !== typeFilter) {
						continue;
					}
					if (
						tagFilter &&
						!tags.some((t) => t === tagFilter || t.startsWith(`${tagFilter}/`))
					) {
						continue;
					}

					let score = 0;
					if (!q) {
						score = note.pinned ? 10 : 1;
					} else {
						const titleL = note.title.toLowerCase();
						const pathL = note.path.toLowerCase();
						const stemL = stemOfPath(note.path).toLowerCase();
						const aliasL = aliases.map((a) => a.toLowerCase());
						const bodyL = note.content.toLowerCase();
						const tagL = tags.join(" ").toLowerCase();

						if (titleL === q || stemL === q) score += 120;
						else if (titleL.startsWith(q) || stemL.startsWith(q)) score += 90;
						else if (titleL.includes(q)) score += 70;
						if (aliasL.some((a) => a === q)) score += 100;
						else if (aliasL.some((a) => a.includes(q))) score += 60;
						if (pathL.includes(q)) score += 50;
						if (tagL.includes(q)) score += 45;
						if (bodyL.includes(q)) score += 30;
						if (score === 0 && words.length > 1) {
							const haystack = `${titleL} ${pathL} ${aliasL.join(" ")} ${tagL} ${bodyL}`;
							if (words.every((w) => haystack.includes(w))) score += 20;
						}
						if (score === 0) continue;
						if (note.pinned) score += 8;
					}

					scored.push({
						note: toSummary(note, spaceNames, outCount, backCount),
						excerpt: buildExcerpt(note.content, opts.query),
						score,
					});
				}

				scored.sort(
					(a, b) =>
						b.score - a.score ||
						Number(b.note.updatedAt) - Number(a.note.updatedAt),
				);
				return scored.slice(0, limit);
			},

			async graph(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const { notes, links } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				if (requestedSpace && !(await access.canReadSpace(requestedSpace))) {
					throw invalid("args", "You do not have access to this space");
				}
				return buildGraphData({
					readableNotes,
					allLinks: links,
					spaceNames,
					...(requestedSpace !== undefined ? { space: requestedSpace } : {}),
					...(opts.includeConnected !== undefined
						? { includeConnected: opts.includeConnected }
						: {}),
					...(opts.centerNoteId ? { centerNoteId: opts.centerNoteId } : {}),
					...(opts.depth !== undefined ? { depth: opts.depth } : {}),
					...(opts.includeGhosts !== undefined
						? { includeGhosts: opts.includeGhosts }
						: {}),
					...(opts.includeOrphans !== undefined
						? { includeOrphans: opts.includeOrphans }
						: {}),
					...(opts.tag ? { tag: opts.tag } : {}),
					...(opts.noteType ? { noteType: opts.noteType } : {}),
				});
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
				const { notes, links, canvases } = await readAllState(ctx);
				const row = canvases.find((c) => c.id === id);
				if (!row || !(await access.canReadSpace(row.space))) {
					throw invalid("args", "Canvas not found");
				}
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const readableById = new Map(readableNotes.map((n) => [n.id, n]));
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, links);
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
				const savedId = await self.tx(async (tx) => {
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
					return row.id;
				}, ctx);

				bumpRevision();
				return service.getCanvas(caller, savedId, ctx);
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
				if (deleted) bumpRevision();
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

				await self.tx(async (tx) => {
					const allLive = await collectAll(tx.rows(notesTable, liveNotesQuery));
					const byKey = new Map(allLive.map((n) => [n.spacePath, n]));
					const touched = new Set<string>();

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
						if (existing) updated += 1;
						else created += 1;
					}

					if (touched.size > 0) {
						await reindexNoteLinksInTx(tx, touched, [...byKey.values()]);
					}
				}, ctx);

				if (created > 0 || updated > 0) bumpRevision();
				return { created, updated, skipped };
			},

			async exportNotes(caller, space, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const { notes } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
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
				const { notes, links } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const fromNote = opts.fromNoteId
					? readableNotes.find((n) => n.id === opts.fromNoteId)
					: undefined;
				const baseSpace = fromNote?.space ?? normalizeSpace(opts.space);
				const basePath = fromNote?.path ?? "";
				const found = resolveLinkTarget(
					baseSpace,
					basePath,
					opts.targetRaw,
					readableNotes,
					"wikilink",
				);
				const readableIds = new Set(readableNotes.map((n) => n.id));
				const { outCount, backCount } = linkCounts(readableIds, links);
				return {
					note: found
						? toSummary(found, spaceNames, outCount, backCount)
						: null,
					suggestedPath: normalizeNotePath(opts.targetRaw),
					suggestedSpace: baseSpace,
				};
			},

			async diagnose(caller, opts, ctx) {
				const access = new AccessChecker(caller, runtimeReg.value, ctx);
				const { notes } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const requestedSpace =
					opts.space !== undefined
						? resolveCallerSpace(caller, opts.space)
						: undefined;
				const items = oxideDiagnose(
					toOxideNotes(readableNotes, spaceNames),
					opts.noteId ?? "",
				);
				const filtered =
					requestedSpace !== undefined && !opts.noteId
						? items.filter((item) => {
								const n = readableNotes.find((r) => r.id === item.note_id);
								return n?.space === requestedSpace;
							})
						: items;
				return filtered.map((d) => ({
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
				const { notes } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				if (!readableNotes.some((n) => n.id === noteId)) {
					return [];
				}
				return oxideUnlinkedMentions(
					toOxideNotes(readableNotes, spaceNames),
					noteId,
				).map((m) => ({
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
				const res = oxideLinkMention(
					source.content,
					opts.line,
					opts.matchedText,
					target.title,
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
				const { notes } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const fromNote = opts.fromNoteId
					? readableNotes.find((n) => n.id === opts.fromNoteId)
					: undefined;
				const sourceSpace =
					fromNote?.space ?? resolveCallerSpace(caller, opts.space);
				return oxideComplete({
					query: opts.query,
					mode: opts.mode ?? "link",
					fromNoteId: opts.fromNoteId ?? "",
					sourceSpace,
					today: todayIsoLocal(),
					dailyFolder: opts.dailyFolder?.trim() || "daily",
					notes: toOxideNotes(readableNotes, spaceNames),
				}).map((item) => ({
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
				const { notes } = await readAllState(ctx);
				const { readableNotes, spaceNames } = await filterReadable(
					access,
					notes,
				);
				const fromNote = opts.fromNoteId
					? readableNotes.find((n) => n.id === opts.fromNoteId)
					: undefined;
				const baseSpace =
					fromNote?.space ?? resolveCallerSpace(caller, opts.space);
				const basePath = fromNote?.path ?? "";
				const target = opts.targetRaw.trim()
					? resolveLinkTarget(
							baseSpace,
							basePath,
							opts.targetRaw,
							readableNotes,
							"wikilink",
						)
					: fromNote;
				if (!target) {
					return {
						found: false,
						noteId: null,
						title: opts.targetRaw,
						path: null,
						spaceName: null,
						markdown: "",
					};
				}
				const sub = opts.subpath ?? "";
				const subKind =
					opts.subpathKind ??
					(sub.startsWith("^") ? "block" : sub ? "heading" : "none");
				const cleanSub =
					subKind === "block" && sub.startsWith("^") ? sub.slice(1) : sub;
				const extracted = oxideExtractEmbed(
					target.path,
					target.content,
					cleanSub,
					subKind,
				);
				return {
					found: extracted.found,
					noteId: target.id,
					title: extracted.found ? extracted.title : target.title,
					path: target.path,
					spaceName: spaceNames.get(target.space) ?? (target.space || "Global"),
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
