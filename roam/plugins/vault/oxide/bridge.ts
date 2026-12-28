// TypeScript WASM bridge for Roam Vault's Blood-compiled Markdown Oxide engine (`oxide.wasm`).
import { readFileSync } from "node:fs";

interface OxideWasmExports {
	readonly memory: WebAssembly.Memory;
	readonly __wasm_call_ctors?: () => void;
	readonly blood_alloc: (size: number, align: number) => number;
	readonly blood_free: (ptr: number, size: number) => void;
	readonly oxide_call: (
		reqPtr: number,
		reqLen: number,
		outPtr: number,
		outLen: number,
	) => number;
}

interface OxidePropPair {
	readonly key: string;
	readonly value: string;
}

interface OxideParsedHeading {
	readonly level: number;
	readonly text: string;
	readonly slug: string;
	readonly line: number;
	readonly end_line: number;
}

interface OxideParsedBlock {
	readonly id: string;
	readonly text: string;
	readonly line: number;
}

interface OxideParsedRef {
	readonly raw: string;
	readonly target: string;
	readonly subpath: string;
	readonly subpath_kind: "none" | "heading" | "block";
	readonly alias: string;
	readonly embed: boolean;
	readonly kind: "wikilink" | "markdown";
	readonly line: number;
	readonly context: string;
}

export interface OxideParsedNote {
	readonly has_frontmatter: boolean;
	readonly title: string;
	readonly description: string;
	readonly note_type: string;
	readonly tags: string[];
	readonly aliases: string[];
	readonly properties: OxidePropPair[];
	readonly headings: OxideParsedHeading[];
	readonly blocks: OxideParsedBlock[];
	readonly refs: OxideParsedRef[];
	readonly word_count: number;
}

export interface OxideVaultNoteInput {
	readonly id: string;
	readonly space: string;
	readonly space_name: string;
	readonly path: string;
	readonly title: string;
	readonly note_type: string;
	readonly tags: string[];
	readonly aliases: string[];
	readonly pinned: boolean;
	readonly content: string;
}

export interface OxideResolvedLinkRow {
	readonly source_id: string;
	readonly target_raw: string;
	readonly target_id: string;
	readonly target_label: string;
	readonly subpath: string;
	readonly subpath_kind: string;
	readonly subpath_valid: boolean;
	readonly embed: boolean;
	readonly context: string;
}

export interface OxideDiagnosticItem {
	readonly note_id: string;
	readonly note_path: string;
	readonly note_title: string;
	readonly line: number;
	readonly kind: "unresolved_note" | "unresolved_heading" | "unresolved_block";
	readonly target_raw: string;
	readonly target_note_id: string;
	readonly message: string;
	readonly usage_count: number;
}

export interface OxideUnlinkedMention {
	readonly source_id: string;
	readonly source_space: string;
	readonly source_space_name: string;
	readonly source_path: string;
	readonly source_title: string;
	readonly line: number;
	readonly matched_text: string;
	readonly context: string;
}

export interface OxideCompletionItem {
	readonly kind: "note" | "heading" | "block" | "tag" | "daily";
	readonly label: string;
	readonly insert_text: string;
	readonly detail: string;
	readonly note_id: string;
	readonly space_name: string;
	readonly score: number;
}

export interface OxideGraphOut {
	readonly nodes: {
		readonly id: string;
		readonly label: string;
		readonly path: string;
		readonly space: string;
		readonly space_name: string;
		readonly note_type: string;
		readonly tags: string[];
		readonly degree: number;
		readonly pinned: boolean;
		readonly ghost: boolean;
		readonly in_focus: boolean;
	}[];
	readonly edges: {
		readonly source: string;
		readonly target: string;
		readonly cross_space: boolean;
	}[];
	readonly stats: {
		readonly notes: number;
		readonly ghosts: number;
		readonly links: number;
		readonly spaces: number;
	};
}

export interface OxideStoredLinkInput {
	readonly source_id: string;
	readonly target_raw: string;
	readonly target_id: string;
	readonly target_label: string;
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const INITIAL_OUT_BYTES = 64 * 1024;

let cachedExports: OxideWasmExports | undefined;

function getExports(): OxideWasmExports {
	if (cachedExports) return cachedExports;
	const wasmUrl = new URL("./oxide.wasm", import.meta.url);
	const bytes = readFileSync(wasmUrl);
	const mod = new WebAssembly.Module(bytes);
	const instance = new WebAssembly.Instance(mod, {});
	const exports = instance.exports as unknown as OxideWasmExports;
	exports.__wasm_call_ctors?.();
	cachedExports = exports;
	return exports;
}

function callOxide<T>(payload: Record<string, unknown>): T {
	const ex = getExports();
	const reqBytes = ENCODER.encode(JSON.stringify(payload));
	const reqPtr = ex.blood_alloc(reqBytes.length, 16) >>> 0;
	if (!reqPtr) throw new Error("Oxide WASM failed to allocate request buffer");

	try {
		new Uint8Array(ex.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);

		let outCap = INITIAL_OUT_BYTES;
		for (let attempt = 0; attempt < 2; attempt++) {
			const allocCap = outCap;
			const outPtr = ex.blood_alloc(allocCap, 16) >>> 0;
			if (!outPtr) {
				throw new Error("Oxide WASM failed to allocate response buffer");
			}
			try {
				const needed =
					ex.oxide_call(reqPtr, reqBytes.length, outPtr, allocCap) >>> 0;
				if (needed === 0) {
					throw new Error("Oxide WASM returned an empty response");
				}
				if (needed <= allocCap) {
					const jsonText = DECODER.decode(
						new Uint8Array(ex.memory.buffer, outPtr, needed),
					);
					const parsed = JSON.parse(jsonText) as T & { error?: string };
					if (
						parsed &&
						typeof parsed === "object" &&
						"error" in parsed &&
						typeof parsed.error === "string"
					) {
						throw new Error(`Oxide error: ${parsed.error}`);
					}
					return parsed;
				}
				outCap = needed;
			} finally {
				ex.blood_free(outPtr, allocCap);
			}
		}
		throw new Error("Oxide WASM response exceeded retry buffer");
	} finally {
		ex.blood_free(reqPtr, reqBytes.length);
	}
}

export function oxideParseNote(path: string, content: string): OxideParsedNote {
	return callOxide<OxideParsedNote>({ op: "parse_note", path, content });
}

export function oxideResolveDaily(
	today: string,
	phrase: string,
	folder: string,
): { readonly ok: boolean; readonly date: string; readonly path: string } {
	return callOxide({ op: "resolve_daily", today, phrase, folder });
}

export function oxideExtractEmbed(
	path: string,
	content: string,
	subpath: string,
	subpathKind: "none" | "heading" | "block",
): {
	readonly found: boolean;
	readonly title: string;
	readonly markdown: string;
} {
	return callOxide({
		op: "extract_embed",
		path,
		content,
		subpath,
		subpath_kind: subpathKind,
	});
}

export function oxideBuildLinks(
	sourceId: string,
	notes: readonly OxideVaultNoteInput[],
): OxideResolvedLinkRow[] {
	return callOxide<{ links: OxideResolvedLinkRow[] }>({
		op: "build_links",
		source_id: sourceId,
		notes,
	}).links;
}

export function oxideResolveTarget(
	sourceSpace: string,
	sourcePath: string,
	targetRaw: string,
	kind: "wikilink" | "markdown",
	notes: readonly OxideVaultNoteInput[],
): {
	readonly found: boolean;
	readonly note_id: string;
	readonly suggested_path: string;
} {
	return callOxide({
		op: "resolve_target",
		source_space: sourceSpace,
		source_path: sourcePath,
		target_raw: targetRaw,
		kind,
		notes,
	});
}

export function oxideDiagnose(
	notes: readonly OxideVaultNoteInput[],
	noteId = "",
): OxideDiagnosticItem[] {
	return callOxide<{ diagnostics: OxideDiagnosticItem[] }>({
		op: "diagnose",
		note_id: noteId,
		notes,
	}).diagnostics;
}

export function oxideUnlinkedMentions(
	notes: readonly OxideVaultNoteInput[],
	noteId: string,
): OxideUnlinkedMention[] {
	return callOxide<{ mentions: OxideUnlinkedMention[] }>({
		op: "unlinked_mentions",
		note_id: noteId,
		notes,
	}).mentions;
}

export function oxideLinkMention(
	content: string,
	line: number,
	matchedText: string,
	targetTitle: string,
): { readonly linked: boolean; readonly text: string } {
	return callOxide({
		op: "link_mention",
		content,
		line,
		matched_text: matchedText,
		target_title: targetTitle,
	});
}

export function oxideComplete(opts: {
	readonly query: string;
	readonly mode: "link" | "tag";
	readonly fromNoteId: string;
	readonly sourceSpace: string;
	readonly today: string;
	readonly dailyFolder: string;
	readonly notes: readonly OxideVaultNoteInput[];
}): OxideCompletionItem[] {
	return callOxide<{ items: OxideCompletionItem[] }>({
		op: "complete",
		query: opts.query,
		mode: opts.mode,
		from_note_id: opts.fromNoteId,
		source_space: opts.sourceSpace,
		today: opts.today,
		daily_folder: opts.dailyFolder,
		notes: opts.notes,
	}).items;
}

export function oxideRewriteLinks(
	content: string,
	oldPath: string,
	newPath: string,
): string {
	return callOxide<{ text: string }>({
		op: "rewrite_links",
		content,
		old_path: oldPath,
		new_path: newPath,
	}).text;
}

export function oxideBuildGraph(opts: {
	readonly notes: readonly OxideVaultNoteInput[];
	readonly links: readonly OxideStoredLinkInput[];
	readonly hasSpaceFilter: boolean;
	readonly spaceFilter: string;
	readonly includeConnected: boolean;
	readonly centerNoteId: string;
	readonly depth: number;
	readonly includeGhosts: boolean;
	readonly includeOrphans: boolean;
	readonly tagFilter: string;
	readonly typeFilter: string;
}): OxideGraphOut {
	return callOxide<OxideGraphOut>({
		op: "build_graph",
		notes: opts.notes,
		links: opts.links,
		has_space_filter: opts.hasSpaceFilter,
		space_filter: opts.spaceFilter,
		include_connected: opts.includeConnected,
		center_note_id: opts.centerNoteId,
		depth: opts.depth,
		include_ghosts: opts.includeGhosts,
		include_orphans: opts.includeOrphans,
		tag_filter: opts.tagFilter,
		type_filter: opts.typeFilter,
	});
}
