import { existsSync, readFileSync } from "node:fs";
import { topics } from "./contents.mjs";
import { layout, slugify, repo } from "./templates.mjs";
import { icon } from "./icons.mjs";
import catalog from "./catalog.json";

const esc = Bun.escapeHTML;
const hosts = {
	pi: "Terminal",
	roam: "Pi Roam",
	apps: "Apps",
	mcp: "MCP",
	skills: "Skills",
	cursor: "Cursor",
};

function source(path) {
	const [group] = path.split("/");
	if (!hosts[group] || !existsSync(path))
		throw new Error("Unknown project: " + path);
	const file = path + "/package.json";
	const manifest = existsSync(file)
		? JSON.parse(readFileSync(file, "utf8"))
		: null;
	const sourceOnly = manifest?.private || manifest?.version === "0.0.0";
	const cli = group === "roam" ? "pi-roam plugin" : manifest?.pi ? "pi" : null;
	const command =
		cli && !sourceOnly ? cli + " install npm:" + manifest.name : null;
	return { group, path, name: manifest?.name, command, sourceOnly };
}
function links(sources) {
	return sources
		.map(
			({ group, path, command, sourceOnly }) => `
    <div>
      <a href="${repo}/tree/dev/${path}">${hosts[group]} · ${sourceOnly ? "Source install" : "Package guide"} ${icon("out")}</a>
      ${command ? `<pre><code>${esc(command)}</code></pre>` : ""}
    </div>`,
		)
		.join("");
}

export function directory(search) {
	const rows = catalog
		.toSorted((a, b) => a.title.localeCompare(b.title, "en"))
		.map(({ title, summary, paths, chapter }) => {
			const id = slugify(title);
			const sources = paths.map(source);
			const labels = sources.map((s) => hosts[s.group]).join(" · ");
			const names = sources.map((s) => s.name).join(" ");
			if (!topics[chapter]) throw new Error("Missing chapter for " + title);
			search.push({
				title,
				section: "Directory · " + labels,
				text: names + " " + summary,
				url: "directory.html#" + id,
			});
			return `<details id="${id}" data-names="${esc(names)}" data-hosts="${sources.map((s) => s.group).join(" ")}">
      <summary><span><strong>${esc(title)}</strong><span>${labels}</span></span>${esc(summary)}${icon("arrow")}</summary>
      <div class="installs">${links(sources)}
      <a class="guide-link" href="${chapter}.html">${topics[chapter]} ${icon("arrow")}</a></div>
    </details>`;
		});
	const description =
		"Find a tool by name or by what you want to do. Open it for installation commands, source and a related guide.";
	return layout({
		slug: "directory",
		title: "Tool directory",
		description,
		body: `
    <section class="directory">
    <h1>Tool directory</h1>
    <p class="lede">${description}</p>
    <p>These guides follow <a href="${repo}/tree/dev">development</a>. Your installed version may differ. Only install tools you trust.</p>
    <div class="filters" hidden>
      <label>${icon("search")}<input type="search" aria-label="Filter tools" placeholder="Filter tools"></label>
      <select aria-label="Filter by platform">
        <option value="">All platforms</option>
        ${Object.entries(hosts)
					.map(([value, title]) => `<option value="${value}">${title}</option>`)
					.join("")}
      </select>
      <span role="status"></span>
    </div>
    ${rows.join("")}
    </section>`,
	});
}
