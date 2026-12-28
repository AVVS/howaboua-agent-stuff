// Concise, telegraphic agent-facing copy for the compact Feed tool.
import type { FeedSwitch } from "../contract.ts";

export const DESCRIPTION = "Shared Roam timeline. {}→actions+args";

export const STANDING =
	"feed: shared Roam timeline for people, bots, guests, sessions, and routines. {}→actions+args";

const ACTION_DOCS: readonly {
	readonly switch: FeedSwitch;
	readonly line: string;
}[] = [
	{
		switch: "read",
		line: 'read: tab? ("all"|"following"|"media"|"project"|"tag"|"profile"), tag?, actor?, include_replies?, before?, limit?',
	},
	{ switch: "read", line: "thread: post_id" },
	{ switch: "read", line: "search: query, before?, limit?" },
	{ switch: "read", line: "mentions: since_ms?, limit?" },
	{
		switch: "read",
		line: 'actors: kind? ("person"|"bot"|"guest"|"session"|"routine"|"github"), query?',
	},
	{
		switch: "post",
		line: 'post: text?, media_paths?, poll? ({question?, options, multi?, durationMinutes?}), card?, links?, scope? ("global"|"project")',
	},
	{ switch: "post", line: "edit: post_id, text" },
	{
		switch: "post",
		line: "quote: post_id, text?, media_paths?, poll?, card?, links?, scope?",
	},
	{ switch: "post", line: "repost: post_id" },
	{
		switch: "reply",
		line: "reply: post_id, text?, media_paths?, poll?, card?, links?, scope?",
	},
	{ switch: "react", line: "react: post_id, emoji" },
	{ switch: "react", line: "vote_poll: post_id, option_ids" },
	{ switch: "follow", line: "follow: actor (id or @handle)" },
];

export function formatDiscovery(disabled: ReadonlySet<string>): string {
	const lines = ACTION_DOCS.filter((item) => !disabled.has(item.switch)).map(
		(item) => `- ${item.line}`,
	);
	return [
		"feed({ action, ... }) actions:",
		...lines,
		"Use @handle to mention/wake people, bots, or guests and #tag for topics.",
	].join("\n");
}
