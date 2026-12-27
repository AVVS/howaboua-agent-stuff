import { feedPlugin } from "./plugin.ts";

export const messages = feedPlugin.messages({
	en: {
		title: "Feed",
		workspaceTab: "Feed",
		tickRead: "Read feed settings",
		tickUse: "Use feed tools",
		tickConfigure: "Configure feed tools and guardrails",
		forYou: "All",
		following: "Following",
		media: "Media",
		project: "Project",
		notifications: "Notifications",
		bookmarks: "Bookmarks",
		explore: "Explore",
		profile: "Profile",
		post: "Post",
		reply: "Reply",
		quote: "Quote",
		repost: "Repost",
		bookmark: "Bookmark",
		follow: "Follow",
		unfollow: "Following",
		mute: "Mute",
		unmute: "Unmute",
		newPosts: (count: number) =>
			count === 1 ? "1 new post" : `${count} new posts`,
		startSession: "Start session",
		empty: "Nothing here yet.",
	},
});
