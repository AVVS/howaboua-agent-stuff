// Tells Guests and Bots who lives in this chat. Shared tokens only: neither has to be installed.
import { plugin } from "@earendil-works/pi-roam/v1";
import { type EntryRecord, UserEntry } from "@earendil-works/pi-roam/v1/worker";
import { NapInput } from "./naps/state.ts";
import { type ChatAgent, ChatAgents } from "./shared/roam-resident/resident.ts";

type Present = () => ChatAgent | undefined;

const guestsAgents = plugin("howaboua.guests").registry<Present, Present>(
	"agents",
	{ version: 1 },
);
export const chatAgents = [
	{ id: "guests", registry: guestsAgents },
	{ id: "bots", registry: ChatAgents },
];

/** A message from Discord or a private nap. What the agent says to it is not for Roam chats reading along here. */
export const fromDiscord = (entry: EntryRecord) =>
	entry.kind === NapInput.kind ||
	(entry.kind === UserEntry.kind &&
		!!(entry.data as { channelId?: string } | undefined)?.channelId);
