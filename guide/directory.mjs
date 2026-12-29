import { existsSync, readFileSync } from "node:fs";
import { topics } from "./contents.mjs";
import { layout, slugify, repo } from "./templates.mjs";
import { icon } from "./icons.mjs";
import catalog from "./catalog.json";
import { published, checkedOn } from "./releases.mjs";
import { sourceInstall } from "./source-install.mjs";
import { changeLinks } from "./changelogs.mjs";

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
	const version = published(path);
	const cli = group === "roam" ? "pi-roam plugin" : manifest?.pi ? "pi" : null;
	const command = cli && version ? cli + " install npm:" + manifest.name : null;
	return { group, path, name: manifest?.name, command, version };
}
function releaseLabel({ group, version }) {
	return (
		hosts[group] + " · " + (version ? "npm " + esc(version) : "Source only")
	);
}

const packages = new Map();
function projects(item) {
	if (!packages.has(item)) packages.set(item, item.paths.map(source));
	return packages.get(item);
}

export function chapterVersions(slug, related, markdown) {
	const commands = new Set(markdown.match(/@howaboua\/[\w-]+/g) ?? []);
	const extras = {
		context: ["Agent Comms", "Codex Provider"],
		browser: ["Guardian"],
	};
	const rows = [];
	let label;
	for (const item of catalog) {
		for (const project of projects(item)) {
			const installed = commands.delete(project.name);
			if (installed && !project.version)
				throw new Error(slug + ": unpublished install " + project.name);
			if (
				!installed &&
				!related.includes(item) &&
				!extras[slug]?.includes(item.title)
			)
				continue;
			label = releaseLabel(project);
			rows.push(
				`<li><a href="directory.html#${slugify(item.title)}">${esc(item.title)}</a> · ${label}</li>`,
			);
		}
	}
	if (commands.size)
		throw new Error(slug + ": unknown installs " + [...commands].join(", "));
	if (!rows.length) throw new Error("No projects for " + slug);
	return `<details class="versions"><summary>Dev guide · ${rows.length === 1 ? label : "Package versions"}</summary>
	This guide follows <a href="${repo}/tree/dev">dev</a>. It can include changes missing from npm even when version numbers match. Checked ${checkedOn}.
	<ul>${rows.join("")}</ul></details>`;
}

function links(sources, changes) {
	return sources
		.map(
			(project) => `
    <div>
      <a href="${repo}/tree/dev/${project.path}">${releaseLabel(project)} · Package guide ${icon("out")}</a>
      ${project.command ? `<pre><code>${esc(project.command)}</code></pre>` : !project.version && project.group === "roam" ? sourceInstall(project.path) : ""}
      <div>${changeLinks(project.name, changes)}</div>
    </div>`,
		)
		.join("");
}

export function directory(search, changes) {
	const rows = catalog
		.toSorted((a, b) => a.title.localeCompare(b.title, "en"))
		.map((item) => {
			const { title, summary, chapter } = item;
			const id = slugify(title);
			const sources = projects(item);
			const labels = sources.map((s) => hosts[s.group]).join(" · ");
			const names = sources.map((s) => s.name).join(" ");
			if (chapter && !topics[chapter])
				throw new Error("Missing chapter for " + title);
			search.push({
				title,
				section: "Directory · " + labels,
				text: names + " " + summary,
				url: "directory.html#" + id,
			});
			return `<details id="${id}" data-names="${esc(names)}" data-hosts="${sources.map((s) => s.group).join(" ")}">
      <summary><span><strong>${esc(title)}</strong><span>${labels}</span></span>${esc(summary)}${icon("arrow")}</summary>
      <div class="installs">${links(sources, changes)}
      ${chapter ? `<a class="guide-link" href="${chapter}.html">${topics[chapter]} ${icon("arrow")}</a>` : ""}</div>
    </details>`;
		});
	const description =
		"Find a tool by name or by what you want to do. Open it for installation instructions and package documentation.";
	return layout({
		slug: "directory",
		title: "Tool directory",
		description,
		body: `
    <section class="directory">
    <h1>Tool directory</h1>
    <p class="lede">${description}</p>
    <p>These guides follow <a href="${repo}/tree/dev">dev</a>. The npm releases shown here were checked on ${checkedOn} and may lack newer features. Only install tools you trust.</p>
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
