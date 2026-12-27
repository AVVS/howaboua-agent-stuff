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

const NAMES = [
	"feed_read",
	"feed_thread",
	"feed_search",
	"feed_mentions",
	"feed_actors",
	"feed_post",
	"feed_reply",
	"feed_quote",
	"feed_repost",
	"feed_react",
	"feed_follow",
	"feed_vote_poll",
] as const;

export const feedPresentations: Record<string, Presentation> =
	Object.fromEntries(
		NAMES.map((name) => [agentTool(FeedKind.name, name), { alias: name }]),
	);
