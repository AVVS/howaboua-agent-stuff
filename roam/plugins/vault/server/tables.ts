import { bool, EpochMs, str } from "@earendil-works/pi-roam/v1";
import { vaultPlugin } from "../plugin.ts";

// Chord SQLite table columns are non-nullable: global space uses "" and unresolved link targetId uses "".
export const NotesTable = vaultPlugin.table("notes", {
	version: 1,
	columns: {
		id: str(),
		space: str(),
		path: str(),
		spacePath: str(),
		title: str(),
		description: str(),
		noteType: str(),
		tagsJson: str(),
		aliasesJson: str(),
		propertiesJson: str(),
		content: str(),
		pinned: bool(),
		createdBy: str(),
		updatedBy: str(),
		createdAt: EpochMs,
		updatedAt: EpochMs,
		deleted: bool(),
	},
	key: ["id"],
	indexes: {
		by_space_path: ["spacePath"],
		by_space_updated: ["space", "updatedAt"],
		by_updated: ["updatedAt"],
		by_type: ["noteType"],
	},
});

export const LinksTable = vaultPlugin.table("links", {
	version: 1,
	columns: {
		key: str(),
		sourceId: str(),
		targetRaw: str(),
		targetId: str(),
		targetLabel: str(),
		context: str(),
	},
	key: ["key"],
	indexes: {
		by_source: ["sourceId"],
		by_target: ["targetId"],
	},
});

export const CanvasesTable = vaultPlugin.table("canvases", {
	version: 1,
	columns: {
		id: str(),
		space: str(),
		name: str(),
		nodesJson: str(),
		edgesJson: str(),
		viewportJson: str(),
		createdAt: EpochMs,
		updatedAt: EpochMs,
		deleted: bool(),
	},
	key: ["id"],
	indexes: {
		by_space_updated: ["space", "updatedAt"],
		by_updated: ["updatedAt"],
	},
});
