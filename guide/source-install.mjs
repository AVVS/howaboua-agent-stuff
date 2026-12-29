import { repo } from "./templates.mjs";

export function sourceInstall(path) {
	const feed = path === "roam/plugins/feed";
	if (
		!feed &&
		path !== "roam/plugins/vault" &&
		path !== "roam/plugins/ui-tweaks"
	)
		return "";

	const prepare = feed
		? "npm --prefix roam/plugins/feed run sync:shared &&\n"
		: "";
	return `<p>Extract the <a href="${repo}/archive/refs/heads/dev.zip">dev ZIP</a> on the computer running Pi Roam 1.12 or later. Keep the folder in place. With Roam running, open a terminal in the extracted folder that contains <code>roam</code>.</p>
<pre><code>${Bun.escapeHTML(prepare)}pi-roam plugin install ./${path}</code></pre>
${feed ? '<a href="feed.html#add-bots-to-feed">Using bots? Install or switch Bots to the same dev folder.</a>' : ""}`;
}
