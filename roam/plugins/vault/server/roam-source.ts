// Native Roam discovery & storage adapter (Documents, Workspaces, Project Markdown files, Canvases).
// Zero SQLite: every note and canvas lives natively in Roam or inside a project folder on disk.
import {
	type EpochMs,
	epochNow,
	invalid,
	pathBelow,
	type ThingId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	DOCUMENT_BYTES_MAX,
	DocumentKind,
} from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	makeThing,
	type ServerRuntime,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
	inFolders,
	placeReachNow,
	reachablePath,
} from "@earendil-works/pi-roam/v1/server/files";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type CanvasEdge,
	type CanvasNode,
	type CanvasViewport,
	MAX_NOTE_BYTES,
	type SpaceInfo,
	VaultCanvasKind,
} from "../contract.ts";
import { normalizeNotePath } from "../markdown.ts";
import { oxideParseNote } from "../oxide/bridge.ts";
import type { RoamContext } from "../plugin.ts";
import type { AccessChecker } from "./access.ts";
import { DEFAULT_CANVAS_VIEWPORT } from "./canvas-kind.ts";
import type { NoteRow } from "./links.ts";

const MAX_WORKSPACES = 300;
const MAX_WORKSPACE_DEPTH = 6;
const MAX_PROJECT_FILES = 400;
const MAX_PROJECT_FILE_BYTES = 256 * 1024;
const ROAM_NAME_MAX = 200;

const EXCLUDED_DIRS = [
	"node_modules",
	".git",
	"dist",
	"build",
	"target",
	".blood",
	".next",
	".worktrees",
	"coverage",
	".turbo",
	".cache",
] as const;
const EXCLUDED_DIR_SET = new Set<string>(EXCLUDED_DIRS);

export type CanvasRow = {
	readonly id: string;
	readonly thingId: ThingId;
	readonly space: string;
	readonly workspaceId: WorkspaceId;
	readonly name: string;
	readonly nodes: CanvasNode[];
	readonly edges: CanvasEdge[];
	readonly viewport: CanvasViewport;
	readonly createdAt: EpochMs;
	readonly updatedAt: EpochMs;
};

export interface DiscoveredWorkspace {
	readonly space: string; // "" for Global (Pi root), else workspaceId
	readonly workspaceId: WorkspaceId;
	readonly name: string;
	readonly kind: SpaceInfo["kind"];
	readonly leaf: boolean;
}

export interface DiscoveredSnapshot {
	readonly piId: WorkspaceId;
	readonly workspaces: DiscoveredWorkspace[];
	readonly workspaceMap: Map<string, DiscoveredWorkspace>;
	readonly notes: NoteRow[];
	readonly canvases: CanvasRow[];
}

export interface ProjectFileCacheEntry {
	readonly mtimeMs: number;
	readonly size: number;
	readonly content: string;
	readonly meta: ParsedMeta;
}

interface ParsedMeta {
	readonly title: string;
	readonly description: string;
	readonly noteType: string;
	readonly tagsJson: string;
	readonly aliasesJson: string;
	readonly propertiesJson: string;
	readonly pinned: boolean;
}

function docNoteId(thingId: ThingId): string {
	return `doc:${thingId}`;
}

function fileNoteId(workspaceId: WorkspaceId, relPath: string): string {
	return `file:${workspaceId}:${relPath}`;
}

export function spacePathKey(space: string, path: string): string {
	return `${space}\t${path.toLowerCase()}`;
}

function parseNoteMeta(path: string, content: string): ParsedMeta {
	const parsed = oxideParseNote(path, content);
	const propsObj: Record<string, string> = {};
	for (const p of parsed.properties) {
		propsObj[p.key] = p.value;
	}
	const pinnedRaw = (propsObj["pinned"] ?? "").trim().toLowerCase();
	const pinned =
		pinnedRaw === "true" || pinnedRaw === "yes" || pinnedRaw === "1";
	return {
		title: parsed.title,
		description: parsed.description,
		noteType: parsed.note_type,
		tagsJson: JSON.stringify(parsed.tags),
		aliasesJson: JSON.stringify(parsed.aliases),
		propertiesJson: JSON.stringify(propsObj),
		pinned,
	};
}

function documentNameFromPath(path: string): string {
	const norm = normalizeNotePath(path);
	const withoutExt = norm.replace(/\.(?:markdown|md|txt)$/iu, "").trim();
	const name = withoutExt || "Untitled";
	return name.length > ROAM_NAME_MAX ? name.slice(0, ROAM_NAME_MAX) : name;
}

function workspaceKindToSpaceKind(kindName: string): SpaceInfo["kind"] {
	if (kindName === SessionWorkspace.name) return "session";
	if (kindName === Project.name) return "project";
	return "other";
}

export function resolveWorkspaceId(
	space: string,
	piId: WorkspaceId,
): WorkspaceId {
	return space ? (space as WorkspaceId) : piId;
}

export function normalizeProjectRelPath(raw: string): string {
	const cleaned = raw.trim().replaceAll("\\", "/").replace(/^\/+/, "");
	if (!cleaned || cleaned.includes("\0")) {
		throw invalid("args", "Invalid file path");
	}
	const parts: string[] = [];
	for (const segment of cleaned.split("/")) {
		const part = segment.trim();
		if (!part || part === ".") continue;
		if (part === "..") {
			throw invalid("args", "File path cannot escape the project folder");
		}
		parts.push(part);
	}
	if (parts.length === 0) {
		throw invalid("args", "Invalid file path");
	}
	const last = parts[parts.length - 1]!;
	if (!/\.(?:md|markdown)$/iu.test(last)) {
		parts[parts.length - 1] = `${last}.md`;
	}
	return parts.join("/");
}

function isMarkdownFilename(relPath: string): boolean {
	return /\.(?:md|markdown)$/iu.test(relPath);
}

function hasExcludedSegment(relPath: string): boolean {
	const parts = relPath.split("/");
	for (let i = 0; i < parts.length; i++) {
		const seg = parts[i]!;
		if (EXCLUDED_DIR_SET.has(seg)) return true;
		if (seg.startsWith(".") && seg !== ".") return true;
	}
	return false;
}

function priorityScore(relPath: string): number {
	const lower = relPath.toLowerCase();
	if (lower === "readme.md") return 0;
	if (lower === "index.md" || lower === "vault/index.md") return 1;
	if (lower.startsWith("vault/")) return 2;
	if (lower.startsWith("docs/")) return 3;
	return 4;
}

function joinPosix(base: string, rel: string): string {
	const trimmedBase =
		base.endsWith("/") && base !== "/" ? base.slice(0, -1) : base;
	if (trimmedBase === "/") return `/${rel}`;
	return `${trimmedBase}/${rel}`;
}

function parentDirOf(fullPath: string): string | null {
	const idx = fullPath.lastIndexOf("/");
	if (idx < 0) return null;
	if (idx === 0) return "/";
	return fullPath.slice(0, idx);
}

async function ensurePathContained(
	host: MachineHost,
	rootCanon: string,
	relPath: string,
	root: Parameters<typeof until>[2],
): Promise<string> {
	const target = joinPosix(rootCanon, relPath);
	const exact = await host.env.canonicalPath(target, root);
	if (exact.ok) {
		if (pathBelow(rootCanon, exact.value) === undefined) {
			throw invalid("args", "File path escapes the project folder");
		}
		return exact.value;
	}
	// File may not exist yet: walk up to nearest existing parent and verify it stays below rootCanon.
	const missingParts: string[] = [];
	let cursor: string | null = target;
	while (cursor && cursor !== rootCanon) {
		const info = await host.env.fileInfo(cursor, root);
		if (info.ok) {
			if (info.value.kind === "symlink") {
				throw invalid(
					"args",
					"File path cannot traverse symlinks outside the project",
				);
			}
			const ancestorCanon = await host.env.canonicalPath(cursor, root);
			if (
				!ancestorCanon.ok ||
				pathBelow(rootCanon, ancestorCanon.value) === undefined
			) {
				throw invalid("args", "File path escapes the project folder");
			}
			return missingParts.length > 0
				? joinPosix(ancestorCanon.value, missingParts.reverse().join("/"))
				: ancestorCanon.value;
		}
		const slash = cursor.lastIndexOf("/");
		if (slash < 0) break;
		missingParts.push(cursor.slice(slash + 1));
		cursor = slash === 0 ? "/" : cursor.slice(0, slash);
	}
	if (pathBelow(rootCanon, target) === undefined) {
		throw invalid("args", "File path escapes the project folder");
	}
	return target;
}

async function walkMarkdownFilesFallback(
	host: MachineHost,
	rootCanon: string,
	root: Parameters<typeof until>[2],
): Promise<string[]> {
	const out: string[] = [];
	const queue: { abs: string; rel: string; depth: number }[] = [
		{ abs: rootCanon, rel: "", depth: 0 },
	];
	let visited = 0;

	while (
		queue.length > 0 &&
		out.length < MAX_PROJECT_FILES * 2 &&
		visited < 600
	) {
		const current = queue.shift()!;
		visited += 1;
		const listed = await host.env.listDir(current.abs, root);
		if (!listed.ok) continue;
		for (const entry of listed.value) {
			if (entry.kind === "symlink") continue;
			if (entry.name.startsWith(".") || EXCLUDED_DIR_SET.has(entry.name)) {
				continue;
			}
			const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
			if (entry.kind === "directory") {
				if (current.depth < 6) {
					queue.push({
						abs: entry.path,
						rel,
						depth: current.depth + 1,
					});
				}
			} else if (entry.kind === "file" && isMarkdownFilename(rel)) {
				out.push(rel);
			}
		}
	}
	return out;
}

async function listProjectMarkdownFiles(
	host: MachineHost,
	rootCanon: string,
	root: Parameters<typeof until>[2],
): Promise<string[]> {
	let candidates: string[] | undefined;
	if (host.env.listFiles) {
		const res = await host.env.listFiles(
			rootCanon,
			{
				hidden: false,
				gitignore: true,
				exclude: EXCLUDED_DIRS,
				maxEntries: 5000,
				timeoutMs: 8000,
			},
			root,
		);
		if (res.ok) {
			candidates = [];
			for (const entry of res.value.entries) {
				if (entry.kind !== "file") continue;
				if (!isMarkdownFilename(entry.path)) continue;
				if (hasExcludedSegment(entry.path)) continue;
				candidates.push(entry.path);
			}
		}
	}
	if (!candidates) {
		candidates = await walkMarkdownFilesFallback(host, rootCanon, root);
	}
	candidates.sort(
		(a, b) => priorityScore(a) - priorityScore(b) || a.localeCompare(b),
	);
	return candidates.slice(0, MAX_PROJECT_FILES);
}

async function resolveProjectLocation(
	runtime: ServerRuntime,
	workspaceId: WorkspaceId,
	ctx: RoamContext,
): Promise<{ machine: MachineId; folder: string } | null> {
	try {
		return await runtime.host.root(async (root) => {
			const defaults = await nearestDefaults(workspaceId, root);
			if (defaults.location?.kind !== "folder") return null;
			return {
				machine: defaults.location.location.machine,
				folder: defaults.location.location.folder,
			};
		}, ctx);
	} catch {
		return null;
	}
}

async function discoverWorkspaces(
	runtime: ServerRuntime,
	access: AccessChecker,
	ctx: RoamContext,
): Promise<{ piId: WorkspaceId; workspaces: DiscoveredWorkspace[] }> {
	return runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		const piId = await things.pi({}, root);
		const visited = new Set<string>([piId]);
		const workspaces: DiscoveredWorkspace[] = [
			{
				space: "",
				workspaceId: piId,
				name: "Global",
				kind: "global",
				leaf: false,
			},
		];

		const queue: { id: WorkspaceId; depth: number }[] = [
			{ id: piId, depth: 0 },
		];

		while (queue.length > 0 && workspaces.length < MAX_WORKSPACES) {
			const current = queue.shift()!;
			if (current.depth >= MAX_WORKSPACE_DEPTH) continue;
			let childRows: {
				workspace: WorkspaceId;
				kind: string;
				name: string;
				leaf: boolean;
			}[] = [];
			try {
				const wsHeld = await root.get(Workspace, { workspace: current.id });
				const watch = await wsHeld.children.watch(root);
				try {
					childRows = watch.value.rows.map((r) => ({
						workspace: r.workspace,
						kind: r.kind,
						name: r.name,
						leaf: r.leaf,
					}));
				} finally {
					await watch.stop();
				}
			} catch {
				continue;
			}

			for (const child of childRows) {
				if (visited.has(child.workspace)) continue;
				visited.add(child.workspace);
				if (await access.canReadSpace(child.workspace)) {
					workspaces.push({
						space: child.workspace,
						workspaceId: child.workspace,
						name: child.name || child.workspace,
						kind: workspaceKindToSpaceKind(child.kind),
						leaf: child.leaf,
					});
				}
				if (!child.leaf && workspaces.length < MAX_WORKSPACES) {
					queue.push({ id: child.workspace, depth: current.depth + 1 });
				}
			}
		}

		return { piId, workspaces };
	}, ctx);
}

async function discoverDocumentsInWorkspace(
	runtime: ServerRuntime,
	access: AccessChecker,
	ws: DiscoveredWorkspace,
	ctx: RoamContext,
): Promise<NoteRow[]> {
	const rawDocs = await runtime.host
		.root(async (root) => {
			const listed = await root.get(ThingsList, {
				workspace: ws.workspaceId,
				kind: DocumentKind.name,
				from: "",
			});
			const watch = await listed.list.watch(root);
			let rows;
			try {
				rows = watch.value.rows
					.filter((r) => r.from === null && !r.hidden && r.available)
					.map((r) => ({ thing: r.thing, name: r.name }));
			} finally {
				await watch.stop();
			}
			if (rows.length === 0) return [];

			const things = await root.get(Things, {});
			const factsList = await things
				.factsOf({ rows: rows.map((r) => r.thing) }, root)
				.catch(() => []);
			const touchedByThing = new Map<string, EpochMs>();
			for (const fact of factsList) {
				touchedByThing.set(fact.row, fact.touchedAt);
			}

			const out: {
				thing: ThingId;
				name: string;
				markdown: string;
				touchedAt: EpochMs;
			}[] = [];
			for (const row of rows) {
				if (!(await access.canReadThing(ws.workspaceId, row.thing))) continue;
				try {
					const docHeld = await root.get(DocumentKind.contract, {
						workspace: ws.workspaceId,
						thing: row.thing,
					});
					if (!docHeld.readText) continue;
					const { markdown } = await docHeld.readText({}, root);
					out.push({
						thing: row.thing,
						name: row.name,
						markdown,
						touchedAt: touchedByThing.get(row.thing) ?? epochNow(),
					});
				} catch {
					// Skip unreadable or transiently unavailable documents.
				}
			}
			return out;
		}, ctx)
		.catch(() => []);

	const usedPaths = new Set<string>();
	const notes: NoteRow[] = [];
	for (const doc of rawDocs) {
		let path = normalizeNotePath(doc.name || "Untitled");
		const keyLower = path.toLowerCase();
		if (usedPaths.has(keyLower)) {
			const suffix = doc.thing.slice(-6);
			const extMatch = /\.(?:markdown|md|txt)$/iu.exec(path);
			const ext = extMatch ? extMatch[0] : ".md";
			const stem = extMatch ? path.slice(0, -ext.length) : path;
			path = `${stem}-${suffix}${ext}`;
		}
		usedPaths.add(path.toLowerCase());

		const meta = parseNoteMeta(path, doc.markdown);
		notes.push({
			id: docNoteId(doc.thing),
			source: "document",
			space: ws.space,
			workspaceId: ws.workspaceId,
			thingId: doc.thing,
			path,
			spacePath: spacePathKey(ws.space, path),
			title: meta.title,
			description: meta.description,
			noteType: meta.noteType,
			tagsJson: meta.tagsJson,
			aliasesJson: meta.aliasesJson,
			propertiesJson: meta.propertiesJson,
			content: doc.markdown,
			pinned: meta.pinned,
			createdBy: "Roam",
			updatedBy: "Roam",
			createdAt: doc.touchedAt,
			updatedAt: doc.touchedAt,
		});
	}
	return notes;
}

async function discoverProjectFilesInWorkspace(
	runtime: ServerRuntime,
	keep: MachineKeep,
	access: AccessChecker,
	ws: DiscoveredWorkspace,
	fileCache: Map<string, ProjectFileCacheEntry>,
	ctx: RoamContext,
): Promise<NoteRow[]> {
	if (ws.kind !== "project") return [];
	return runtime.host
		.root(async (root) => {
			const defaults = await nearestDefaults(ws.workspaceId, root);
			if (defaults.location?.kind !== "folder") return [];
			const { machine, folder } = defaults.location.location;

			const things = await root.get(Things, {});
			const reach = await placeReachNow(
				things,
				{ workspace: ws.workspaceId, machine },
				access.roamCaller(),
				root as unknown as Parameters<typeof placeReachNow>[3],
			);
			if (reach.kind === "none") return [];

			const host = await reachMachine(
				things,
				keep,
				ws.workspaceId,
				machine,
				root,
			);
			if (!host) return [];

			const rootCanonRes = await host.env.canonicalPath(folder, root);
			if (!rootCanonRes.ok) return [];
			const rootCanon = rootCanonRes.value;

			if (reach.kind === "read" && !inFolders(reach.folders, rootCanon)) {
				return [];
			}

			const relPaths = await listProjectMarkdownFiles(host, rootCanon, root);
			const notes: NoteRow[] = [];

			for (const relPath of relPaths) {
				const absPath = joinPosix(rootCanon, relPath);
				const infoRes = await host.env.fileInfo(absPath, root);
				if (!infoRes.ok || infoRes.value.kind !== "file") continue;
				if (infoRes.value.size > MAX_PROJECT_FILE_BYTES) continue;

				const cacheKey = `${ws.workspaceId}\t${relPath}`;
				let cached = fileCache.get(cacheKey);
				if (
					!cached ||
					cached.mtimeMs !== infoRes.value.mtimeMs ||
					cached.size !== infoRes.value.size
				) {
					if (reach.kind === "read") {
						try {
							await reachablePath(host, reach, ws.workspaceId, absPath, root);
						} catch {
							continue;
						}
					}
					const readRes = await host.env.readTextFile(absPath, root);
					if (!readRes.ok) continue;
					const content = readRes.value;
					const meta = parseNoteMeta(relPath, content);
					cached = {
						mtimeMs: infoRes.value.mtimeMs,
						size: infoRes.value.size,
						content,
						meta,
					};
					fileCache.set(cacheKey, cached);
				}

				const ts = Math.round(infoRes.value.mtimeMs) as EpochMs;
				notes.push({
					id: fileNoteId(ws.workspaceId, relPath),
					source: "file",
					space: ws.space,
					workspaceId: ws.workspaceId,
					machine,
					projectRoot: rootCanon,
					path: relPath,
					spacePath: spacePathKey(ws.space, relPath),
					title: cached.meta.title,
					description: cached.meta.description,
					noteType: cached.meta.noteType,
					tagsJson: cached.meta.tagsJson,
					aliasesJson: cached.meta.aliasesJson,
					propertiesJson: cached.meta.propertiesJson,
					content: cached.content,
					pinned: cached.meta.pinned,
					createdBy: ws.name,
					updatedBy: ws.name,
					createdAt: ts,
					updatedAt: ts,
				});
			}

			return notes;
		}, ctx)
		.catch(() => []);
}

async function discoverCanvasesInWorkspace(
	runtime: ServerRuntime,
	access: AccessChecker,
	ws: DiscoveredWorkspace,
	ctx: RoamContext,
): Promise<CanvasRow[]> {
	return runtime.host
		.root(async (root) => {
			const listed = await root.get(ThingsList, {
				workspace: ws.workspaceId,
				kind: VaultCanvasKind.name,
				from: "",
			});
			const watch = await listed.list.watch(root);
			let rows;
			try {
				rows = watch.value.rows
					.filter((r) => r.from === null && !r.hidden && r.available)
					.map((r) => ({ thing: r.thing, name: r.name }));
			} finally {
				await watch.stop();
			}
			if (rows.length === 0) return [];

			const things = await root.get(Things, {});
			const factsList = await things
				.factsOf({ rows: rows.map((r) => r.thing) }, root)
				.catch(() => []);
			const touchedByThing = new Map<string, EpochMs>();
			for (const fact of factsList) {
				touchedByThing.set(fact.row, fact.touchedAt);
			}

			const out: CanvasRow[] = [];
			for (const row of rows) {
				if (!(await access.canReadThing(ws.workspaceId, row.thing))) continue;
				try {
					const held = await root.get(VaultCanvasKind.contract, {
						workspace: ws.workspaceId,
						thing: row.thing,
					});
					if (!held.nodes || !held.edges || !held.viewport) continue;
					const [nodes, edges, viewport] = await Promise.all([
						until(held.nodes, () => true, root),
						until(held.edges, () => true, root),
						until(held.viewport, () => true, root),
					]);
					const ts = touchedByThing.get(row.thing) ?? epochNow();
					out.push({
						id: row.thing,
						thingId: row.thing,
						space: ws.space,
						workspaceId: ws.workspaceId,
						name: row.name || "Untitled Canvas",
						nodes: nodes ?? [],
						edges: edges ?? [],
						viewport: viewport ?? DEFAULT_CANVAS_VIEWPORT,
						createdAt: ts,
						updatedAt: ts,
					});
				} catch {
					// Skip unreadable canvases.
				}
			}
			return out;
		}, ctx)
		.catch(() => []);
}

export async function discoverSnapshot(
	runtime: ServerRuntime,
	keep: MachineKeep,
	access: AccessChecker,
	fileCache: Map<string, ProjectFileCacheEntry>,
	ctx: RoamContext,
): Promise<DiscoveredSnapshot> {
	const { piId, workspaces } = await discoverWorkspaces(runtime, access, ctx);
	const workspaceMap = new Map<string, DiscoveredWorkspace>();
	for (const ws of workspaces) workspaceMap.set(ws.space, ws);

	// Cap concurrency gently across workspaces.
	const notes: NoteRow[] = [];
	const canvases: CanvasRow[] = [];
	const BATCH = 6;
	for (let i = 0; i < workspaces.length; i += BATCH) {
		const slice = workspaces.slice(i, i + BATCH);
		const results = await Promise.all(
			slice.map(async (ws) => {
				const [docs, files, wsCanvases] = await Promise.all([
					discoverDocumentsInWorkspace(runtime, access, ws, ctx),
					discoverProjectFilesInWorkspace(
						runtime,
						keep,
						access,
						ws,
						fileCache,
						ctx,
					),
					discoverCanvasesInWorkspace(runtime, access, ws, ctx),
				]);
				return { docs, files, wsCanvases };
			}),
		);
		for (const res of results) {
			notes.push(...res.docs, ...res.files);
			canvases.push(...res.wsCanvases);
		}
	}

	notes.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
	canvases.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));

	return { piId, workspaces, workspaceMap, notes, canvases };
}

export async function getPiWorkspaceId(
	runtime: ServerRuntime,
	ctx: RoamContext,
): Promise<WorkspaceId> {
	return runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		return things.pi({}, root);
	}, ctx);
}

export async function createDocumentNote(
	runtime: ServerRuntime,
	access: AccessChecker,
	workspaceId: WorkspaceId,
	space: string,
	path: string,
	content: string,
	ctx: RoamContext,
): Promise<NoteRow> {
	if (!(await access.canMakeInWorkspace(workspaceId))) {
		throw invalid(
			"args",
			"You do not have permission to create documents here",
		);
	}
	if (Buffer.byteLength(content, "utf8") > DOCUMENT_BYTES_MAX) {
		throw invalid("args", "Document exceeds the 2 MiB size limit");
	}
	const name = documentNameFromPath(path);
	const created = await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		return makeThing(
			things,
			DocumentKind,
			{
				workspace: workspaceId,
				name,
				input: { markdown: content },
				by: access.sourceOfCaller(),
			},
			root,
		);
	}, ctx);

	const now = epochNow();
	const normPath = normalizeNotePath(path);
	const meta = parseNoteMeta(normPath, content);
	return {
		id: docNoteId(created.thing),
		source: "document",
		space,
		workspaceId,
		thingId: created.thing,
		path: normPath,
		spacePath: spacePathKey(space, normPath),
		title: meta.title,
		description: meta.description,
		noteType: meta.noteType,
		tagsJson: meta.tagsJson,
		aliasesJson: meta.aliasesJson,
		propertiesJson: meta.propertiesJson,
		content,
		pinned: meta.pinned,
		createdBy: access.authorLabel(),
		updatedBy: access.authorLabel(),
		createdAt: now,
		updatedAt: now,
	};
}

export async function writeDocumentNote(
	runtime: ServerRuntime,
	access: AccessChecker,
	note: NoteRow,
	content: string,
	ctx: RoamContext,
): Promise<NoteRow> {
	if (!note.thingId) throw invalid("args", "Invalid document note");
	if (!(await access.canWriteThing(note.workspaceId, note.thingId))) {
		throw invalid("args", "You do not have permission to edit this document");
	}
	if (Buffer.byteLength(content, "utf8") > DOCUMENT_BYTES_MAX) {
		throw invalid("args", "Document exceeds the 2 MiB size limit");
	}
	await runtime.host.root(async (root) => {
		const docHeld = await root.get(DocumentKind.contract, {
			workspace: note.workspaceId,
			thing: note.thingId!,
		});
		if (!docHeld.writeText) {
			throw invalid("args", "Document cannot be written");
		}
		await docHeld.writeText({ markdown: content }, root);
	}, ctx);
	const now = epochNow();
	const meta = parseNoteMeta(note.path, content);
	return {
		...note,
		title: meta.title,
		description: meta.description,
		noteType: meta.noteType,
		tagsJson: meta.tagsJson,
		aliasesJson: meta.aliasesJson,
		propertiesJson: meta.propertiesJson,
		content,
		pinned: meta.pinned,
		updatedBy: access.authorLabel(),
		updatedAt: now,
	};
}

export async function renameDocumentNote(
	runtime: ServerRuntime,
	access: AccessChecker,
	note: NoteRow,
	nextPath: string,
	ctx: RoamContext,
): Promise<NoteRow> {
	if (!note.thingId) throw invalid("args", "Invalid document note");
	if (!(await access.canWriteThing(note.workspaceId, note.thingId))) {
		throw invalid("args", "You do not have permission to rename this document");
	}
	const nextName = documentNameFromPath(nextPath);
	await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		await things.rename({ thing: note.thingId!, name: nextName }, root);
	}, ctx);
	const now = epochNow();
	const meta = parseNoteMeta(nextPath, note.content);
	return {
		...note,
		path: nextPath,
		spacePath: spacePathKey(note.space, nextPath),
		title: meta.title,
		description: meta.description,
		noteType: meta.noteType,
		tagsJson: meta.tagsJson,
		aliasesJson: meta.aliasesJson,
		propertiesJson: meta.propertiesJson,
		pinned: meta.pinned,
		updatedBy: access.authorLabel(),
		updatedAt: now,
	};
}

export async function deleteDocumentNote(
	runtime: ServerRuntime,
	access: AccessChecker,
	note: NoteRow,
	ctx: RoamContext,
): Promise<void> {
	if (!note.thingId) throw invalid("args", "Invalid document note");
	if (!(await access.canDeleteThing(note.workspaceId, note.thingId))) {
		throw invalid("args", "You do not have permission to delete this document");
	}
	await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		await things.remove({ thing: note.thingId! }, root);
	}, ctx);
}

export async function writeProjectFile(
	runtime: ServerRuntime,
	keep: MachineKeep,
	access: AccessChecker,
	workspaceId: WorkspaceId,
	space: string,
	relPathRaw: string,
	content: string,
	createOnly: boolean,
	fileCache: Map<string, ProjectFileCacheEntry>,
	ctx: RoamContext,
): Promise<NoteRow> {
	const relPath = normalizeProjectRelPath(relPathRaw);
	if (Buffer.byteLength(content, "utf8") > MAX_NOTE_BYTES) {
		throw invalid("args", `Note exceeds ${MAX_NOTE_BYTES} bytes`);
	}
	const loc = await resolveProjectLocation(runtime, workspaceId, ctx);
	if (!loc) {
		throw invalid("args", "This project does not have a folder on disk");
	}
	if (!(await access.canWriteProjectFiles(workspaceId, loc.machine))) {
		throw invalid(
			"args",
			"You do not have permission to write files in this project",
		);
	}

	const { rootCanon, mtimeMs, size } = await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		const host = await reachMachine(
			things,
			keep,
			workspaceId,
			loc.machine,
			root,
		);
		if (!host) {
			throw invalid("args", "Project machine is unreachable");
		}
		const rootRes = await host.env.canonicalPath(loc.folder, root);
		if (!rootRes.ok) {
			throw invalid("args", "Project folder is unreachable");
		}
		const target = await ensurePathContained(
			host,
			rootRes.value,
			relPath,
			root,
		);
		if (createOnly) {
			const exists = await host.env.exists(target, root);
			if (exists.ok && exists.value) {
				throw invalid("args", `A file already exists at ${relPath}`);
			}
		}
		const parent = parentDirOf(target);
		if (parent && parent !== rootRes.value) {
			const mk = await host.env.createDir(parent, { recursive: true }, root);
			if (!mk.ok) {
				throw invalid("args", mk.error.message || "Could not create folder");
			}
		}
		const wr = await host.env.writeFile(target, content, root);
		if (!wr.ok) {
			throw invalid("args", wr.error.message || "Could not write file");
		}
		const info = await host.env.fileInfo(target, root);
		return {
			rootCanon: rootRes.value,
			mtimeMs: info.ok ? info.value.mtimeMs : Date.now(),
			size: info.ok ? info.value.size : Buffer.byteLength(content, "utf8"),
		};
	}, ctx);

	const meta = parseNoteMeta(relPath, content);
	fileCache.set(`${workspaceId}\t${relPath}`, { mtimeMs, size, content, meta });
	const ts = Math.round(mtimeMs) as EpochMs;
	return {
		id: fileNoteId(workspaceId, relPath),
		source: "file",
		space,
		workspaceId,
		machine: loc.machine,
		projectRoot: rootCanon,
		path: relPath,
		spacePath: spacePathKey(space, relPath),
		title: meta.title,
		description: meta.description,
		noteType: meta.noteType,
		tagsJson: meta.tagsJson,
		aliasesJson: meta.aliasesJson,
		propertiesJson: meta.propertiesJson,
		content,
		pinned: meta.pinned,
		createdBy: access.authorLabel(),
		updatedBy: access.authorLabel(),
		createdAt: ts,
		updatedAt: ts,
	};
}

export async function renameProjectFile(
	runtime: ServerRuntime,
	keep: MachineKeep,
	access: AccessChecker,
	note: NoteRow,
	nextRelPathRaw: string,
	fileCache: Map<string, ProjectFileCacheEntry>,
	ctx: RoamContext,
): Promise<NoteRow> {
	const nextRelPath = normalizeProjectRelPath(nextRelPathRaw);
	const machine = note.machine;
	const projectRoot = note.projectRoot;
	if (!machine || !projectRoot) {
		throw invalid("args", "Project file metadata is missing");
	}
	if (!(await access.canWriteProjectFiles(note.workspaceId, machine))) {
		throw invalid(
			"args",
			"You do not have permission to rename files in this project",
		);
	}

	const { mtimeMs, size } = await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		const host = await reachMachine(
			things,
			keep,
			note.workspaceId,
			machine,
			root,
		);
		if (!host) throw invalid("args", "Project machine is unreachable");
		const src = await ensurePathContained(host, projectRoot, note.path, root);
		const dst = await ensurePathContained(host, projectRoot, nextRelPath, root);
		if (src !== dst) {
			const exists = await host.env.exists(dst, root);
			if (exists.ok && exists.value) {
				throw invalid("args", `A file already exists at ${nextRelPath}`);
			}
			const parent = parentDirOf(dst);
			if (parent && parent !== projectRoot) {
				await host.env.createDir(parent, { recursive: true }, root);
			}
			const mv = await host.env.renameFile(src, dst, root);
			if (!mv.ok) {
				throw invalid("args", mv.error.message || "Could not rename file");
			}
		}
		const info = await host.env.fileInfo(dst, root);
		return {
			mtimeMs: info.ok ? info.value.mtimeMs : Date.now(),
			size: info.ok ? info.value.size : Buffer.byteLength(note.content, "utf8"),
		};
	}, ctx);

	fileCache.delete(`${note.workspaceId}\t${note.path}`);
	const meta = parseNoteMeta(nextRelPath, note.content);
	fileCache.set(`${note.workspaceId}\t${nextRelPath}`, {
		mtimeMs,
		size,
		content: note.content,
		meta,
	});
	const ts = Math.round(mtimeMs) as EpochMs;
	return {
		...note,
		id: fileNoteId(note.workspaceId, nextRelPath),
		path: nextRelPath,
		spacePath: spacePathKey(note.space, nextRelPath),
		title: meta.title,
		description: meta.description,
		noteType: meta.noteType,
		tagsJson: meta.tagsJson,
		aliasesJson: meta.aliasesJson,
		propertiesJson: meta.propertiesJson,
		pinned: meta.pinned,
		updatedBy: access.authorLabel(),
		updatedAt: ts,
	};
}

export async function deleteProjectFile(
	runtime: ServerRuntime,
	keep: MachineKeep,
	access: AccessChecker,
	note: NoteRow,
	fileCache: Map<string, ProjectFileCacheEntry>,
	ctx: RoamContext,
): Promise<void> {
	const machine = note.machine;
	const projectRoot = note.projectRoot;
	if (!machine || !projectRoot) {
		throw invalid("args", "Project file metadata is missing");
	}
	if (!(await access.canWriteProjectFiles(note.workspaceId, machine))) {
		throw invalid(
			"args",
			"You do not have permission to delete files in this project",
		);
	}
	await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		const host = await reachMachine(
			things,
			keep,
			note.workspaceId,
			machine,
			root,
		);
		if (!host) throw invalid("args", "Project machine is unreachable");
		const target = await ensurePathContained(
			host,
			projectRoot,
			note.path,
			root,
		);
		const rm = await host.env.remove(target, { force: true }, root);
		if (!rm.ok) {
			throw invalid("args", rm.error.message || "Could not delete file");
		}
	}, ctx);
	fileCache.delete(`${note.workspaceId}\t${note.path}`);
}

export async function createCanvasThing(
	runtime: ServerRuntime,
	access: AccessChecker,
	workspaceId: WorkspaceId,
	space: string,
	name: string,
	nodes: CanvasNode[],
	edges: CanvasEdge[],
	viewport: CanvasViewport,
	ctx: RoamContext,
): Promise<CanvasRow> {
	if (!(await access.canMakeInWorkspace(workspaceId))) {
		throw invalid("args", "You do not have permission to create canvases here");
	}
	const cleanName = name.trim().slice(0, ROAM_NAME_MAX) || "Untitled Canvas";
	const created = await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		return makeThing(
			things,
			VaultCanvasKind,
			{
				workspace: workspaceId,
				name: cleanName,
				input: { nodes, edges, viewport },
				by: access.sourceOfCaller(),
			},
			root,
		);
	}, ctx);
	const now = epochNow();
	return {
		id: created.thing,
		thingId: created.thing,
		space,
		workspaceId,
		name: cleanName,
		nodes,
		edges,
		viewport,
		createdAt: now,
		updatedAt: now,
	};
}

export async function saveCanvasThing(
	runtime: ServerRuntime,
	access: AccessChecker,
	existing: CanvasRow,
	name: string,
	nodes: CanvasNode[],
	edges: CanvasEdge[],
	viewport: CanvasViewport,
	ctx: RoamContext,
): Promise<CanvasRow> {
	if (!(await access.canWriteThing(existing.workspaceId, existing.thingId))) {
		throw invalid("args", "You do not have permission to edit this canvas");
	}
	const cleanName = name.trim().slice(0, ROAM_NAME_MAX) || "Untitled Canvas";
	await runtime.host.root(async (root) => {
		const held = await root.get(VaultCanvasKind.contract, {
			workspace: existing.workspaceId,
			thing: existing.thingId,
		});
		if (!held.save) {
			throw invalid("args", "Canvas cannot be saved");
		}
		await held.save({ nodes, edges, viewport }, root);
		if (cleanName !== existing.name) {
			const things = await root.get(Things, {});
			await things.rename({ thing: existing.thingId, name: cleanName }, root);
		}
	}, ctx);
	return {
		...existing,
		name: cleanName,
		nodes,
		edges,
		viewport,
		updatedAt: epochNow(),
	};
}

export async function deleteCanvasThing(
	runtime: ServerRuntime,
	access: AccessChecker,
	existing: CanvasRow,
	ctx: RoamContext,
): Promise<void> {
	if (!(await access.canDeleteThing(existing.workspaceId, existing.thingId))) {
		throw invalid("args", "You do not have permission to delete this canvas");
	}
	await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		await things.remove({ thing: existing.thingId }, root);
	}, ctx);
}
