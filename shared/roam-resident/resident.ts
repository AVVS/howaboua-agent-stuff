// Shared optional registry tokens for resident agents sharing a Roam session.
import { plugin } from "@earendil-works/pi-roam/v1";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";

export type ChatAgent = {
	/** What people call it. Saying it calls the agent, as @Pi does. */
	readonly name: string;
	/** Whether an entry brings in words from somewhere else, such as Discord. The answer goes back there. */
	readonly outside?: (entry: EntryRecord) => boolean;
};

type Present = () => ChatAgent | undefined;
type Flag = () => boolean;

const bots = plugin("howaboua.bots");

/** Who a chat's own agent is there, and which entries belong to an outside channel. */
export const ChatAgents = bots.registry<Present, Present>("agents", {
	version: 1,
});

/** True when another resident (e.g. Disca naps) owns quiet rest/rollover on this session. */
export const RestOwners = bots.registry<Flag, Flag>("rest-owners", {
	version: 1,
});

/** True when a BotKind resident is active on this session. */
export const BotPresent = bots.registry<Flag, Flag>("present", {
	version: 1,
});
