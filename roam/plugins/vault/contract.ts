import {
	admin,
	arr,
	bool,
	editor,
	EpochMs,
	type IdOf,
	int,
	map,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	participant,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { AgentTools } from "@earendil-works/pi-roam/v1/harness";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { messages } from "./messages.ts";
import { vaultPlugin } from "./plugin.ts";

export const VAULT_SWITCHES = ["read", "write", "delete", "canvas"] as const;
export const VaultSwitch = oneOf(...VAULT_SWITCHES);
export type VaultSwitch = Static<typeof VaultSwitch>;

export const DefaultWriteScope = oneOf("place", "global");
export type DefaultWriteScope = Static<typeof DefaultWriteScope>;

export const MAX_NOTE_BYTES = 512 * 1024;
export const MAX_NOTE_ID_LENGTH = 768;
export const MAX_CANVAS_NODES = 400;
export const MAX_CANVAS_EDGES = 800;

export const NoteSource = oneOf("document", "file");
export type NoteSource = Static<typeof NoteSource>;

export const DEFAULT_VAULT_SETTINGS = {
	disabled: [] as VaultSwitch[],
	defaultScope: "place" as DefaultWriteScope,
	dailyFolder: "daily",
};

export const VaultKind = vaultPlugin.thing("tools", {
	implements: AgentTools,
	version: 1,
	override: true,
	make: { atLeast: { people: editor, agents: admin } },
	state: {
		disabled: arr(VaultSwitch),
		defaultScope: DefaultWriteScope,
		dailyFolder: str({ min: 1, max: 120 }),
	},
	methods: {
		switchTool: method(
			obj({ tool: VaultSwitch, on: bool() }),
			arr(VaultSwitch),
		),
		updateSettings: method(
			obj({
				defaultScope: opt(DefaultWriteScope),
				dailyFolder: opt(str({ min: 1, max: 120 })),
			}),
			obj({
				defaultScope: DefaultWriteScope,
				dailyFolder: str({ min: 1, max: 120 }),
			}),
		),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["disabled", "defaultScope", "dailyFolder"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["read"],
			atLeast: viewer,
		},
		configure: {
			label: messages.message("tickConfigure"),
			gives: ["read", "switchTool", "updateSettings"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({
		disabled: arr(VaultSwitch),
		defaultScope: DefaultWriteScope,
		dailyFolder: str({ min: 1, max: 120 }),
	}),
	seed: {
		name: "Vault",
		input: DEFAULT_VAULT_SETTINGS,
	},
});

export type VaultId = IdOf<typeof VaultKind>;
export const VaultId = str<VaultId>();

/** Mention a Vault note in any chat (`@` autocomplete + worker expansion). */
export const VaultNoteMention = defineMentionType(
	vaultPlugin.id("note"),
	obj({ noteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
);

export const SpaceInfo = obj({
	id: str(),
	name: str(),
	kind: oneOf("global", "project", "session", "other"),
	noteCount: int({ min: 0 }),
});
export type SpaceInfo = Static<typeof SpaceInfo>;

export const NoteSummary = obj({
	id: str(),
	space: str(),
	spaceName: str(),
	path: str(),
	title: str(),
	description: str(),
	noteType: str(),
	tags: arr(str()),
	aliases: arr(str()),
	pinned: bool(),
	outLinkCount: int({ min: 0 }),
	backlinkCount: int({ min: 0 }),
	updatedAt: EpochMs,
	createdAt: EpochMs,
	updatedBy: str(),
	source: opt(NoteSource),
});
export type NoteSummary = Static<typeof NoteSummary>;

export const OutgoingLink = obj({
	targetRaw: str(),
	targetId: nullable(str()),
	targetTitle: str(),
	targetPath: nullable(str()),
	targetSpace: nullable(str()),
	label: str(),
	resolved: bool(),
});
export type OutgoingLink = Static<typeof OutgoingLink>;

export const Backlink = obj({
	sourceId: str(),
	sourceSpace: str(),
	sourceSpaceName: str(),
	sourcePath: str(),
	sourceTitle: str(),
	sourceType: str(),
	context: str(),
});
export type Backlink = Static<typeof Backlink>;

export const NoteDetail = obj({
	id: str(),
	space: str(),
	spaceName: str(),
	path: str(),
	title: str(),
	description: str(),
	noteType: str(),
	tags: arr(str()),
	aliases: arr(str()),
	properties: map(str()),
	content: str(),
	pinned: bool(),
	createdBy: str(),
	updatedBy: str(),
	createdAt: EpochMs,
	updatedAt: EpochMs,
	outgoing: arr(OutgoingLink),
	backlinks: arr(Backlink),
	source: opt(NoteSource),
});
export type NoteDetail = Static<typeof NoteDetail>;

export const SearchHit = obj({
	note: NoteSummary,
	excerpt: str(),
	score: num(),
});
export type SearchHit = Static<typeof SearchHit>;

export const GraphNode = obj({
	id: str(),
	label: str(),
	path: str(),
	space: str(),
	spaceName: str(),
	noteType: str(),
	tags: arr(str()),
	degree: int({ min: 0 }),
	pinned: bool(),
	ghost: bool(),
	inFocus: bool(),
});
export type GraphNode = Static<typeof GraphNode>;

export const GraphEdge = obj({
	source: str(),
	target: str(),
	crossSpace: bool(),
});
export type GraphEdge = Static<typeof GraphEdge>;

export const GraphData = obj({
	nodes: arr(GraphNode),
	edges: arr(GraphEdge),
	stats: obj({
		notes: int({ min: 0 }),
		ghosts: int({ min: 0 }),
		links: int({ min: 0 }),
		spaces: int({ min: 0 }),
	}),
});
export type GraphData = Static<typeof GraphData>;

export const DiagnosticItem = obj({
	noteId: str(),
	notePath: str(),
	noteTitle: str(),
	line: int({ min: 0 }),
	kind: oneOf("unresolved_note", "unresolved_heading", "unresolved_block"),
	targetRaw: str(),
	targetNoteId: str(),
	message: str(),
	usageCount: int({ min: 0 }),
});
export type DiagnosticItem = Static<typeof DiagnosticItem>;

export const UnlinkedMention = obj({
	sourceId: str(),
	sourceSpace: str(),
	sourceSpaceName: str(),
	sourcePath: str(),
	sourceTitle: str(),
	line: int({ min: 0 }),
	matchedText: str(),
	context: str(),
});
export type UnlinkedMention = Static<typeof UnlinkedMention>;

export const CompletionItem = obj({
	kind: oneOf("note", "heading", "block", "tag", "daily"),
	label: str(),
	insertText: str(),
	detail: str(),
	noteId: str(),
	spaceName: str(),
	score: int({ min: 0 }),
});
export type CompletionItem = Static<typeof CompletionItem>;

export const EmbedResult = obj({
	found: bool(),
	noteId: nullable(str()),
	title: str(),
	path: nullable(str()),
	spaceName: nullable(str()),
	markdown: str(),
});
export type EmbedResult = Static<typeof EmbedResult>;

export const CanvasNodeKind = oneOf("note", "text", "group");
export type CanvasNodeKind = Static<typeof CanvasNodeKind>;

export const CanvasSide = oneOf("top", "right", "bottom", "left");
export type CanvasSide = Static<typeof CanvasSide>;

export const CanvasColor = oneOf(
	"default",
	"blue",
	"green",
	"amber",
	"coral",
	"violet",
	"teal",
);
export type CanvasColor = Static<typeof CanvasColor>;

export const CanvasNode = obj({
	id: str({ min: 1, max: 80 }),
	kind: CanvasNodeKind,
	x: num(),
	y: num(),
	w: num({ min: 100, max: 3000 }),
	h: num({ min: 60, max: 3000 }),
	color: opt(CanvasColor),
	noteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
	label: opt(str({ max: 200 })),
	text: opt(str({ max: 20_000 })),
});
export type CanvasNode = Static<typeof CanvasNode>;

export const CanvasEdge = obj({
	id: str({ min: 1, max: 80 }),
	fromNode: str({ min: 1, max: 80 }),
	fromSide: CanvasSide,
	toNode: str({ min: 1, max: 80 }),
	toSide: CanvasSide,
	label: opt(str({ max: 120 })),
	color: opt(CanvasColor),
});
export type CanvasEdge = Static<typeof CanvasEdge>;

export const CanvasViewport = obj({
	x: num(),
	y: num(),
	zoom: num({ min: 0.15, max: 4 }),
});
export type CanvasViewport = Static<typeof CanvasViewport>;

export const CanvasSummary = obj({
	id: str(),
	space: str(),
	spaceName: str(),
	name: str(),
	nodeCount: int({ min: 0 }),
	edgeCount: int({ min: 0 }),
	updatedAt: EpochMs,
	createdAt: EpochMs,
});
export type CanvasSummary = Static<typeof CanvasSummary>;

export const CanvasDetail = obj({
	id: str(),
	space: str(),
	spaceName: str(),
	name: str(),
	nodes: arr(CanvasNode),
	edges: arr(CanvasEdge),
	viewport: CanvasViewport,
	resolvedNotes: map(NoteSummary),
	updatedAt: EpochMs,
	createdAt: EpochMs,
});
export type CanvasDetail = Static<typeof CanvasDetail>;

export const OverviewResult = obj({
	notes: arr(NoteSummary),
	spaces: arr(SpaceInfo),
	tags: arr(obj({ tag: str(), count: int({ min: 0 }) })),
	types: arr(obj({ noteType: str(), count: int({ min: 0 }) })),
	canvases: arr(CanvasSummary),
});
export type OverviewResult = Static<typeof OverviewResult>;

export const SaveNoteInput = obj({
	id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
	space: opt(str({ max: 128 })),
	path: str({ min: 1, max: 512 }),
	content: str({ max: MAX_NOTE_BYTES }),
	pinned: opt(bool()),
	createOnly: opt(bool()),
	source: opt(NoteSource),
});
export type SaveNoteInput = Static<typeof SaveNoteInput>;

export const NotePatch = obj({
	old: str({ min: 1, max: MAX_NOTE_BYTES }),
	new: str({ max: MAX_NOTE_BYTES }),
});
export type NotePatch = Static<typeof NotePatch>;

export const ImportFileInput = obj({
	path: str({ min: 1, max: 512 }),
	content: str({ max: MAX_NOTE_BYTES }),
});
export type ImportFileInput = Static<typeof ImportFileInput>;

export const ExportedNote = obj({
	space: str(),
	spaceName: str(),
	path: str(),
	content: str(),
	updatedAt: EpochMs,
});
export type ExportedNote = Static<typeof ExportedNote>;

export const SaveCanvasInput = obj({
	id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
	space: opt(str({ max: 128 })),
	name: str({ min: 1, max: 200 }),
	nodes: arr(CanvasNode, { max: MAX_CANVAS_NODES }),
	edges: arr(CanvasEdge, { max: MAX_CANVAS_EDGES }),
	viewport: opt(CanvasViewport),
});
export type SaveCanvasInput = Static<typeof SaveCanvasInput>;

export const CanvasState = obj({
	nodes: arr(CanvasNode, { max: MAX_CANVAS_NODES }),
	edges: arr(CanvasEdge, { max: MAX_CANVAS_EDGES }),
	viewport: CanvasViewport,
});
export type CanvasState = Static<typeof CanvasState>;

/** Native Roam Thing storing a Vault spatial canvas (replaces the old SQLite canvases table). */
export const VaultCanvasKind = vaultPlugin.thing("canvas", {
	version: 1,
	make: { atLeast: editor },
	state: {
		nodes: arr(CanvasNode),
		edges: arr(CanvasEdge),
		viewport: CanvasViewport,
	},
	methods: {
		save: method(CanvasState, CanvasState),
	},
	ticks: {
		read: {
			label: messages.message("tickCanvasRead"),
			gives: ["nodes", "edges", "viewport"],
			atLeast: viewer,
		},
		write: {
			label: messages.message("tickCanvasWrite"),
			gives: ["read", "save"],
			atLeast: participant,
		},
	},
	input: obj({
		nodes: opt(arr(CanvasNode, { max: MAX_CANVAS_NODES })),
		edges: opt(arr(CanvasEdge, { max: MAX_CANVAS_EDGES })),
		viewport: opt(CanvasViewport),
	}),
});
export type VaultCanvasId = IdOf<typeof VaultCanvasKind>;
export const VaultCanvasId = str<VaultCanvasId>();

/** Person-facing Vault API (used by sidebar App, Workspace tab, and Session side pane). */
export const VaultApi = vaultPlugin.remote("api", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, name: str() }),
	state: {
		revision: int(),
	},
	methods: {
		overview: method(
			obj({
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				refresh: opt(bool()),
			}),
			OverviewResult,
		),
		getNote: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			NoteDetail,
		),
		getNoteByPath: method(
			obj({
				space: opt(str({ max: 128 })),
				path: str({ min: 1, max: 512 }),
			}),
			nullable(NoteDetail),
		),
		saveNote: method(SaveNoteInput, NoteDetail),
		renameNote: method(
			obj({
				id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }),
				path: str({ min: 1, max: 512 }),
				space: opt(str({ max: 128 })),
				updateLinks: opt(bool()),
			}),
			NoteDetail,
		),
		deleteNote: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			bool(),
		),
		togglePin: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }), pinned: bool() }),
			NoteSummary,
		),
		openDaily: method(
			obj({
				date: opt(str({ max: 32 })),
				space: opt(str({ max: 128 })),
				folder: opt(str({ max: 120 })),
			}),
			NoteDetail,
		),
		search: method(
			obj({
				query: str({ max: 300 }),
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				tag: opt(str({ max: 120 })),
				noteType: opt(str({ max: 120 })),
				limit: opt(int({ min: 1, max: 100 })),
			}),
			obj({ hits: arr(SearchHit) }),
		),
		graph: method(
			obj({
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				centerNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				depth: opt(int({ min: 1, max: 3 })),
				includeGhosts: opt(bool()),
				includeOrphans: opt(bool()),
				tag: opt(str({ max: 120 })),
				noteType: opt(str({ max: 120 })),
			}),
			GraphData,
		),
		listCanvases: method(
			obj({ space: opt(str({ max: 128 })) }),
			obj({ canvases: arr(CanvasSummary) }),
		),
		getCanvas: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			CanvasDetail,
		),
		saveCanvas: method(SaveCanvasInput, CanvasDetail),
		deleteCanvas: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			bool(),
		),
		importNotes: method(
			obj({
				space: opt(str({ max: 128 })),
				overwrite: opt(bool()),
				files: arr(ImportFileInput, { min: 1, max: 250 }),
			}),
			obj({ created: int(), updated: int(), skipped: int() }),
		),
		exportNotes: method(
			obj({ space: opt(str({ max: 128 })) }),
			obj({ notes: arr(ExportedNote) }),
		),
		resolveTarget: method(
			obj({
				fromNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				targetRaw: str({ min: 1, max: 512 }),
			}),
			obj({
				note: nullable(NoteSummary),
				suggestedPath: str(),
				suggestedSpace: str(),
			}),
		),
		diagnose: method(
			obj({
				noteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
			}),
			obj({ diagnostics: arr(DiagnosticItem) }),
		),
		unlinkedMentions: method(
			obj({ noteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			obj({ mentions: arr(UnlinkedMention) }),
		),
		linkMention: method(
			obj({
				sourceNoteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }),
				targetNoteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }),
				line: int({ min: 1 }),
				matchedText: str({ min: 1, max: 200 }),
			}),
			bool(),
		),
		complete: method(
			obj({
				query: str({ max: 200 }),
				mode: opt(oneOf("link", "tag")),
				fromNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				dailyFolder: opt(str({ max: 120 })),
			}),
			obj({ items: arr(CompletionItem) }),
		),
		embed: method(
			obj({
				fromNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				targetRaw: str({ min: 1, max: 512 }),
				subpath: opt(str({ max: 256 })),
				subpathKind: opt(oneOf("none", "heading", "block")),
			}),
			EmbedResult,
		),
	},
});

/** Worker-facing Vault API (used by agent tools and @mention expansion). */
export const VaultWorkerApi = vaultPlugin.remote("worker-api", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		checkNote: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			bool(),
		),
		overview: method(
			obj({
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				refresh: opt(bool()),
			}),
			OverviewResult,
		),
		getNote: method(
			obj({
				id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				path: opt(str({ max: 512 })),
			}),
			NoteDetail,
		),
		saveNote: method(SaveNoteInput, NoteDetail),
		editNote: method(
			obj({
				id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				path: opt(str({ max: 512 })),
				edits: arr(NotePatch, { min: 1, max: 50 }),
			}),
			NoteDetail,
		),
		appendNote: method(
			obj({
				id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				path: opt(str({ max: 512 })),
				text: str({ min: 1, max: MAX_NOTE_BYTES }),
			}),
			NoteDetail,
		),
		deleteNote: method(
			obj({
				id: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				path: opt(str({ max: 512 })),
			}),
			bool(),
		),
		openDaily: method(
			obj({
				date: opt(str({ max: 32 })),
				space: opt(str({ max: 128 })),
				folder: opt(str({ max: 120 })),
				append: opt(str({ max: MAX_NOTE_BYTES })),
			}),
			NoteDetail,
		),
		search: method(
			obj({
				query: str({ max: 300 }),
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				tag: opt(str({ max: 120 })),
				noteType: opt(str({ max: 120 })),
				limit: opt(int({ min: 1, max: 50 })),
			}),
			obj({ hits: arr(SearchHit) }),
		),
		graph: method(
			obj({
				space: opt(str({ max: 128 })),
				includeConnected: opt(bool()),
				centerNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				depth: opt(int({ min: 1, max: 3 })),
				includeGhosts: opt(bool()),
				includeOrphans: opt(bool()),
			}),
			GraphData,
		),
		listCanvases: method(
			obj({ space: opt(str({ max: 128 })) }),
			obj({ canvases: arr(CanvasSummary) }),
		),
		getCanvas: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			CanvasDetail,
		),
		saveCanvas: method(SaveCanvasInput, CanvasDetail),
		deleteCanvas: method(
			obj({ id: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			bool(),
		),
		diagnose: method(
			obj({
				noteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
			}),
			obj({ diagnostics: arr(DiagnosticItem) }),
		),
		unlinkedMentions: method(
			obj({ noteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }) }),
			obj({ mentions: arr(UnlinkedMention) }),
		),
		linkMention: method(
			obj({
				sourceNoteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }),
				targetNoteId: str({ min: 1, max: MAX_NOTE_ID_LENGTH }),
				line: int({ min: 1 }),
				matchedText: str({ min: 1, max: 200 }),
			}),
			bool(),
		),
		complete: method(
			obj({
				query: str({ max: 200 }),
				mode: opt(oneOf("link", "tag")),
				fromNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				dailyFolder: opt(str({ max: 120 })),
			}),
			obj({ items: arr(CompletionItem) }),
		),
		embed: method(
			obj({
				fromNoteId: opt(str({ max: MAX_NOTE_ID_LENGTH })),
				space: opt(str({ max: 128 })),
				targetRaw: str({ min: 1, max: 512 }),
				subpath: opt(str({ max: 256 })),
				subpathKind: opt(oneOf("none", "heading", "block")),
			}),
			EmbedResult,
		),
	},
});
