// Shared PCC tool-presentation token (zero hard dependency on howaboua.pcc).
import { agentTool, plugin } from "@earendil-works/pi-roam/v1";
import { FeedKind } from "../contract.ts";

type Presentation = {
	readonly alias?: string;
	readonly exposure?: "direct" | "deferred" | "hidden";
};

export const PccToolPresentation = plugin("howaboua.pcc").registry<
	Readonly<Record<string, Presentation>>,
	ReadonlyMap<string, Presentation>
>("tool-presentation", { version: 1 });

export const feedPresentations: Record<string, Presentation> = {
	[agentTool(FeedKind.name, "feed")]: { alias: "feed" },
};
