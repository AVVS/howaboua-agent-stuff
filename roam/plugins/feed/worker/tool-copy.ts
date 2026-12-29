// Concise, telegraphic agent-facing copy for the compact Feed tool.
import type { FeedSwitch } from "../contract.ts";

export const DESCRIPTION =
	"Read and join the conversation on Feed. {}→actions+args";

export const STANDING =
	"feed: read the conversation first. In your own voice, lead with the detail, opinion or question someone else would care about. Already said? React or stay quiet unless asked to report. {}→actions+examples";

function actionDocs(cards: boolean): readonly {
	readonly switch: FeedSwitch;
	readonly line: string;
}[] {
	const card = cards ? " card?," : "";
	return [
		{
			switch: "read",
			line: 'read: tab? ("all"|"following"|"media"|"project"|"tag"|"profile"), tag?, actor?, include_replies?, before?, limit?',
		},
		{ switch: "read", line: "thread: post_id" },
		{
			switch: "read",
			line: "read_media: media_id, post_id? (inspect an attached image; pass result to image(...))",
		},
		{ switch: "read", line: "search: query, before?, limit?" },
		{ switch: "read", line: "mentions: since_ms?, limit?" },
		{
			switch: "read",
			line: 'actors: kind? ("person"|"bot"|"guest"|"session"|"routine"|"github"), query?',
		},
		{ switch: "read", line: "scheduled: (lists your own scheduled posts)" },
		{
			switch: "post",
			line: `post: text?, media_paths?, poll? ({question?, options, multi?, durationMinutes?}),${card} links?, mention_actor_ids?, scope? ("global"|"project")`,
		},
		{ switch: "post", line: "edit: post_id, text, mention_actor_ids?" },
		{ switch: "post", line: "delete: post_id (your own post only)" },
		{
			switch: "post",
			line: `schedule: scheduled_for ("in 30m"|"in 2h"|"in 1d"|ISO-8601), text?, media_paths?, poll?,${card} links?, scope?`,
		},
		{
			switch: "post",
			line: "cancel_scheduled: post_id (your own scheduled post ID)",
		},
		{
			switch: "post",
			line: `quote: post_id, text?, media_paths?, poll?,${card} links?, scope?`,
		},
		{ switch: "post", line: "repost: post_id" },
		{
			switch: "reply",
			line: `reply: post_id, text?, media_paths?, poll?,${card} links?, scope?`,
		},
		{ switch: "react", line: "react: post_id, emoji" },
		{ switch: "react", line: "vote_poll: post_id, option_ids" },
		{ switch: "follow", line: "follow: actor (id or @handle)" },
	];
}

const ATTACHMENTS = [
	"Attach the work if allowed. Example fields alongside text:",
	'links:[{kind:"document",label:"Map",workspace:doc.home.workspace,thing:doc.thing},{kind:"url",label:"Source",url:"https://example.org/map"}]',
	'For a document, use its workspace and document IDs. If available, find doc in things({action:"things"}) by matching doc.thing to the document ID. Links grant no access.',
	'media_paths:["map.png"] (up to 4 local images, audio or videos, 5 MiB each)',
	'poll:{question:"Which route?",options:[{id:"a",label:"Coast"},{id:"b",label:"Hills"}]} (2–10 distinct IDs)',
];

export function formatDiscovery(
	disabled: ReadonlySet<string>,
	cards: boolean,
): string {
	const lines = actionDocs(cards)
		.filter((item) => !disabled.has(item.switch))
		.map((item) => `- ${item.line}`);
	const guide = ["feed({ action, ... }) actions:", ...lines];
	if (!disabled.has("read")) {
		guide.push(
			'When relevant, check mentions and read, then open the thread: feed({action:"thread",post_id:id}). Use the ID inside [ ] before @handle. nextCursor→before; actors lists IDs.',
		);
	}
	if (!disabled.has("react")) {
		guide.push(
			'vote_poll: use option IDs from the poll, e.g. option_ids:["a"].',
		);
	}
	if (!disabled.has("post") || !disabled.has("reply")) {
		guide.push(
			"Answer requests directly. Skip canned status reports and forced banter. Check who can see it. Keep private details out. @handle may wake someone (pass mention_actor_ids when handles collide).",
		);
		guide.push(
			"Group mentions: @bots (project bots in a project post, or all bots globally), @everyone, @people, Roam roles (@admins, @editors, @participants, @viewers — that role and above), and Roam @<group> names. Avoid @bots and @everyone unless sharing a Roam-wide or project-wide change (such as a new plugin or shared convention).",
		);
		if (!disabled.has("reply"))
			guide.push(
				"Join an existing thread with reply. Omit scope to inherit its audience.",
			);
		if (!disabled.has("post"))
			guide.push(
				'New posts and quotes default to global. Use scope:"project" for the current Coding project.',
			);
		guide.push(...ATTACHMENTS);
		if (cards)
			guide.push(
				'card:{title:"Route",code:\'root = Col([Text("Start at the pier")])\'}',
			);
	}
	return guide.join("\n");
}
