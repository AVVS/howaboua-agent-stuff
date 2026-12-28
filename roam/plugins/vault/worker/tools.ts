// Compact single-tool Vault surface with {} deferred discovery and switch gating.
import {
	agentTool,
	arr,
	bool,
	int,
	obj,
	oneOf,
	opt,
	str,
	unknown,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	CanvasEdge,
	CanvasNode,
	CanvasViewport,
	type DefaultWriteScope,
	MAX_CANVAS_EDGES,
	MAX_CANVAS_NODES,
	MAX_NOTE_BYTES,
	MAX_NOTE_ID_LENGTH,
	NotePatch,
	VaultKind,
	type VaultSwitch,
	VaultWorkerApi,
} from "../contract.ts";
import { DESCRIPTION, formatDiscovery } from "./tool-copy.ts";

export const VAULT_TOOL = agentTool(VaultKind.name, "vault");

const VaultAction = oneOf(
	"list",
	"read",
	"search",
	"graph",
	"diagnose",
	"unlinked_mentions",
	"link_mention",
	"complete",
	"embed",
	"write",
	"edit",
	"append",
	"daily",
	"delete",
	"canvas_list",
	"canvas_read",
	"canvas_save",
	"canvas_delete",
);

const ACTION_SWITCH: Readonly<Record<string, VaultSwitch>> = {
	list: "read",
	read: "read",
	search: "read",
	graph: "read",
	diagnose: "read",
	unlinked_mentions: "read",
	complete: "read",
	embed: "read",
	write: "write",
	edit: "write",
	append: "write",
	daily: "write",
	link_mention: "write",
	delete: "delete",
	canvas_list: "canvas",
	canvas_read: "canvas",
	canvas_save: "canvas",
	canvas_delete: "canvas",
};

function resolveSpaceArg(
	raw: string | undefined,
	mode: "read" | "write",
	hereWorkspace: () => WorkspaceId | undefined,
	defaultScope: DefaultWriteScope,
): string | undefined {
	const trimmed = raw?.trim();
	if (trimmed) {
		const lower = trimmed.toLowerCase();
		if (lower === "all") return undefined;
		if (lower === "global") return "";
		if (lower === "here") return hereWorkspace() ?? "";
		return trimmed;
	}
	if (mode === "read") {
		return hereWorkspace();
	}
	return defaultScope === "global" ? "" : (hereWorkspace() ?? "");
}

export function buildVaultTool(
	disabled: ReadonlySet<string>,
	defaultScope: DefaultWriteScope,
	dailyFolder: string,
	hereWorkspace: () => WorkspaceId | undefined,
): CodeModeTool {
	return defineTool({
		name: VAULT_TOOL,
		description: DESCRIPTION,
		parameters: obj({
			action: opt(VaultAction),
			id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			path: opt(str({ max: 512 })),
			space: opt(str({ max: 128 })),
			include_connected: opt(bool()),
			content: opt(str({ max: MAX_NOTE_BYTES })),
			text: opt(str({ max: MAX_NOTE_BYTES })),
			edits: opt(arr(NotePatch, { min: 1, max: 50 })),
			pinned: opt(bool()),
			query: opt(str({ max: 300 })),
			tag: opt(str({ max: 120 })),
			type: opt(str({ max: 120 })),
			limit: opt(int({ min: 1, max: 50 })),
			date: opt(str({ max: 32 })),
			append: opt(str({ max: MAX_NOTE_BYTES })),
			center_note_id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			depth: opt(int({ min: 1, max: 3 })),
			include_ghosts: opt(bool()),
			include_orphans: opt(bool()),
			canvas_id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			name: opt(str({ max: 200 })),
			nodes: opt(arr(CanvasNode, { max: MAX_CANVAS_NODES })),
			edges: opt(arr(CanvasEdge, { max: MAX_CANVAS_EDGES })),
			viewport: opt(CanvasViewport),
			mode: opt(oneOf("link", "tag")),
			from_note_id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			target: opt(str({ max: 512 })),
			subpath: opt(str({ max: 256 })),
			source_id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			target_id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
			line: opt(int({ min: 1 })),
			matched_text: opt(str({ max: 200 })),
		}),
		structuredOutputSchema: unknown(),
		execute: async (args, _api, context) => {
			if (!args.action) {
				return answered({
					help: formatDiscovery(disabled, defaultScope, dailyFolder),
				});
			}

			const needed = ACTION_SWITCH[args.action];
			if (needed && disabled.has(needed)) {
				throw new Error(
					`Vault action "${args.action}" is disabled here (${needed} switch is off).`,
				);
			}

			const result = await chord(async (ctx) => {
				const api = await ctx.get(VaultWorkerApi, {});

				switch (args.action) {
					case "list": {
						const space = resolveSpaceArg(
							args.space,
							"read",
							hereWorkspace,
							defaultScope,
						);
						const overview = await api.overview(
							{
								...(space !== undefined ? { space } : {}),
								includeConnected: args.include_connected ?? true,
							},
							ctx,
						);
						return {
							scope: space === undefined ? "all" : space || "global",
							total: overview.notes.length,
							notes: overview.notes.map((n) => ({
								id: n.id,
								path: n.path,
								title: n.title,
								space: n.space || "global",
								spaceName: n.spaceName,
								...(n.noteType ? { type: n.noteType } : {}),
								tags: n.tags,
								...(n.pinned ? { pinned: true } : {}),
								links: n.outLinkCount,
								backlinks: n.backlinkCount,
							})),
							spaces: overview.spaces,
							tags: overview.tags.slice(0, 30),
							types: overview.types,
							canvases: overview.canvases.length,
						};
					}

					case "read": {
						if (!args.id && !args.path) {
							throw new Error('read requires "id" or "path"');
						}
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						return api.getNote(
							{
								...(args.id ? { id: args.id } : {}),
								...(args.path ? { path: args.path } : {}),
								...(space !== undefined ? { space } : {}),
							},
							ctx,
						);
					}

					case "search": {
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						return api.search(
							{
								query: args.query ?? "",
								...(space !== undefined ? { space } : {}),
								includeConnected: args.include_connected ?? true,
								...(args.tag ? { tag: args.tag } : {}),
								...(args.type ? { noteType: args.type } : {}),
								...(args.limit !== undefined ? { limit: args.limit } : {}),
							},
							ctx,
						);
					}

					case "graph": {
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: args.center_note_id
									? undefined
									: hereWorkspace();
						const data = await api.graph(
							{
								...(space !== undefined ? { space } : {}),
								includeConnected: args.include_connected ?? true,
								...(args.center_note_id
									? { centerNoteId: args.center_note_id }
									: {}),
								...(args.depth !== undefined ? { depth: args.depth } : {}),
								includeGhosts: args.include_ghosts ?? true,
								includeOrphans: args.include_orphans ?? true,
							},
							ctx,
						);
						const hubs = [...data.nodes]
							.filter((n) => !n.ghost)
							.sort((a, b) => b.degree - a.degree)
							.slice(0, 15)
							.map((n) => ({
								id: n.id,
								path: n.path,
								title: n.label,
								space: n.spaceName,
								degree: n.degree,
							}));
						const orphans = data.nodes
							.filter((n) => !n.ghost && n.degree === 0)
							.slice(0, 20)
							.map((n) => ({ id: n.id, path: n.path, title: n.label }));
						const unresolved = data.nodes
							.filter((n) => n.ghost)
							.slice(0, 20)
							.map((n) => ({ target: n.label, mentions: n.degree }));
						return {
							stats: data.stats,
							hubs,
							orphans,
							unresolved,
						};
					}

					case "diagnose": {
						let noteId = args.id;
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						if (!noteId && args.path) {
							const loaded = await api.getNote(
								{
									path: args.path,
									...(space !== undefined ? { space } : {}),
								},
								ctx,
							);
							noteId = loaded.id;
						}
						return api.diagnose(
							{
								...(noteId ? { noteId } : {}),
								...(space !== undefined ? { space } : {}),
							},
							ctx,
						);
					}

					case "unlinked_mentions": {
						let noteId = args.id;
						if (!noteId && args.path) {
							const space =
								args.space !== undefined
									? resolveSpaceArg(
											args.space,
											"read",
											hereWorkspace,
											defaultScope,
										)
									: undefined;
							const loaded = await api.getNote(
								{
									path: args.path,
									...(space !== undefined ? { space } : {}),
								},
								ctx,
							);
							noteId = loaded.id;
						}
						if (!noteId) {
							throw new Error('unlinked_mentions requires "id" or "path"');
						}
						return api.unlinkedMentions({ noteId }, ctx);
					}

					case "link_mention": {
						if (
							!args.source_id ||
							!args.target_id ||
							args.line === undefined ||
							!args.matched_text
						) {
							throw new Error(
								'link_mention requires "source_id", "target_id", "line", and "matched_text"',
							);
						}
						const linked = await api.linkMention(
							{
								sourceNoteId: args.source_id,
								targetNoteId: args.target_id,
								line: args.line,
								matchedText: args.matched_text,
							},
							ctx,
						);
						return { linked };
					}

					case "complete": {
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: hereWorkspace();
						return api.complete(
							{
								query: args.query ?? "",
								...(args.mode ? { mode: args.mode } : {}),
								...(args.from_note_id ? { fromNoteId: args.from_note_id } : {}),
								...(space !== undefined ? { space } : {}),
								dailyFolder,
							},
							ctx,
						);
					}

					case "embed": {
						if (!args.target) throw new Error('embed requires "target"');
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: hereWorkspace();
						return api.embed(
							{
								targetRaw: args.target,
								...(args.subpath ? { subpath: args.subpath } : {}),
								...(args.from_note_id ? { fromNoteId: args.from_note_id } : {}),
								...(space !== undefined ? { space } : {}),
							},
							ctx,
						);
					}

					case "write": {
						if (!args.path) throw new Error('write requires "path"');
						if (args.content === undefined) {
							throw new Error('write requires "content"');
						}
						const space = resolveSpaceArg(
							args.space,
							"write",
							hereWorkspace,
							defaultScope,
						);
						const note = await api.saveNote(
							{
								...(args.id ? { id: args.id } : {}),
								space: space ?? "",
								path: args.path,
								content: args.content,
								...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
							},
							ctx,
						);
						return {
							id: note.id,
							path: note.path,
							title: note.title,
							space: note.space || "global",
							spaceName: note.spaceName,
							tags: note.tags,
							outgoing: note.outgoing,
							backlinks: note.backlinks.length,
						};
					}

					case "edit": {
						if (!args.id && !args.path) {
							throw new Error('edit requires "id" or "path"');
						}
						if (!args.edits?.length) {
							throw new Error('edit requires "edits"');
						}
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"write",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						const note = await api.editNote(
							{
								...(args.id ? { id: args.id } : {}),
								...(args.path ? { path: args.path } : {}),
								...(space !== undefined ? { space } : {}),
								edits: args.edits,
							},
							ctx,
						);
						return {
							id: note.id,
							path: note.path,
							title: note.title,
							outgoing: note.outgoing,
							backlinks: note.backlinks.length,
						};
					}

					case "append": {
						if (!args.id && !args.path) {
							throw new Error('append requires "id" or "path"');
						}
						const text = args.text ?? args.content ?? args.append;
						if (!text) throw new Error('append requires "text"');
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"write",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						const note = await api.appendNote(
							{
								...(args.id ? { id: args.id } : {}),
								...(args.path ? { path: args.path } : {}),
								...(space !== undefined ? { space } : {}),
								text,
							},
							ctx,
						);
						return { id: note.id, path: note.path, title: note.title };
					}

					case "daily": {
						const space = resolveSpaceArg(
							args.space,
							"write",
							hereWorkspace,
							defaultScope,
						);
						return api.openDaily(
							{
								...(args.date ? { date: args.date } : {}),
								space: space ?? "",
								folder: dailyFolder,
								...(args.append ? { append: args.append } : {}),
							},
							ctx,
						);
					}

					case "delete": {
						if (!args.id && !args.path) {
							throw new Error('delete requires "id" or "path"');
						}
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"write",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						const deleted = await api.deleteNote(
							{
								...(args.id ? { id: args.id } : {}),
								...(args.path ? { path: args.path } : {}),
								...(space !== undefined ? { space } : {}),
							},
							ctx,
						);
						return { deleted };
					}

					case "canvas_list": {
						const space =
							args.space !== undefined
								? resolveSpaceArg(
										args.space,
										"read",
										hereWorkspace,
										defaultScope,
									)
								: undefined;
						return api.listCanvases(
							{ ...(space !== undefined ? { space } : {}) },
							ctx,
						);
					}

					case "canvas_read": {
						if (!args.canvas_id) {
							throw new Error('canvas_read requires "canvas_id"');
						}
						return api.getCanvas({ id: args.canvas_id }, ctx);
					}

					case "canvas_save": {
						if (!args.name) throw new Error('canvas_save requires "name"');
						const space = resolveSpaceArg(
							args.space,
							"write",
							hereWorkspace,
							defaultScope,
						);
						return api.saveCanvas(
							{
								...(args.canvas_id ? { id: args.canvas_id } : {}),
								space: space ?? "",
								name: args.name,
								nodes: args.nodes ?? [],
								edges: args.edges ?? [],
								...(args.viewport ? { viewport: args.viewport } : {}),
							},
							ctx,
						);
					}

					case "canvas_delete": {
						if (!args.canvas_id) {
							throw new Error('canvas_delete requires "canvas_id"');
						}
						const deleted = await api.deleteCanvas({ id: args.canvas_id }, ctx);
						return { deleted };
					}
					default: {
						throw new Error(`Unknown action "${String(args.action)}"`);
					}
				}
			}, context);

			return answered(result);
		},
	});
}
