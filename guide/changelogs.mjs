import { readdirSync, readFileSync } from "node:fs";
import { layout, repo, slugify } from "./templates.mjs";
import { icon } from "./icons.mjs";
import { mergeNotes } from "../scripts/release-note-groups.mjs";
import { indexWorkspaces } from "../scripts/workspace-dirs.mjs";
import catalog from "./catalog.json";

const esc = Bun.escapeHTML;
const packageId = (name) => slugify(name.replace(/^@howaboua\//, ""));

function devChanges() {
	const entries = new Map();
	for (const file of readdirSync(".changeset").sort()) {
		if (!file.endsWith(".md") || file === "README.md") continue;
		const path = ".changeset/" + file;
		const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
		const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
		if (!match) throw new Error("Invalid changeset: " + path);
		for (const name of Object.keys(Bun.YAML.parse(match[1]))) {
			const previous = entries.get(name);
			const body = previous ? mergeNotes([previous.body, match[2]]) : match[2];
			entries.set(name, { body });
		}
	}
	return entries;
}

// scripts/sync-monorepo-changelog.mjs collects each package's latest entry on main.
function mainChanges() {
	const result = Bun.spawnSync(["git", "show", "origin/main:CHANGELOG.md"], {
		env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
	});
	// Source archives and shallow local checkouts have only the last synced summary.
	const text = result.success
		? result.stdout.toString()
		: readFileSync("CHANGELOG.md", "utf8");
	const entries = new Map();
	const sections = text.split(/^### (?=@howaboua\/)/m).slice(1);
	for (const section of sections) {
		const match = section
			.trim()
			.match(/^([^ ]+) — (.+)\n+([\s\S]*?)\n+\[Full changelog\]\(\.\/(.+)\)$/);
		if (!match)
			throw new Error("Invalid main changelog: " + section.slice(0, 80));
		const [, name, heading, body, path] = match;
		entries.set(name, { body, version: heading.replace(/^\[|\]$/g, ""), path });
	}
	if (!entries.size) throw new Error("Empty main changelog");
	return entries;
}

function row({ name, title, body, version, path }) {
	const id = packageId(name);
	return `<details id="${id}" data-names="${esc(name)}">
	<summary><span><strong>${esc(title)}</strong><span>${esc(name)}</span></span>${version ? esc(version) : ""}${icon("arrow")}</summary>
	<div class="prose">${Bun.markdown.html(body)}
	${path ? `<a href="${repo}/blob/main/${esc(path)}">Full changelog ${icon("out")}</a>` : ""}</div></details>`;
}

export function changelogs(pages, search) {
	const { allWorkspaces } = indexWorkspaces(process.cwd());
	const titles = new Map();
	for (const item of catalog)
		for (const path of item.paths) {
			const name = allWorkspaces.get(path)?.pkg.name;
			if (name) titles.set(name, item.title);
		}
	const dev = devChanges(),
		main = mainChanges();
	for (const [branch, entries] of [
		["Dev", dev],
		["Main", main],
	]) {
		const pending = branch === "Dev";
		const slug = pending ? "changelog" : "changelog-main";
		const title = "Changelog · " + branch;
		const description = pending
			? "Pending changes on dev. These may change before release."
			: "The latest entry from each package changelog on main.";
		search.push({
			title,
			section: "Changelog",
			text: description,
			url: slug + ".html",
		});
		const rows = Array.from(entries, ([name, entry]) => ({
			...entry,
			name,
			title: titles.get(name) ?? name,
		})).sort(
			(a, b) =>
				a.title.localeCompare(b.title, "en") ||
				a.name.localeCompare(b.name, "en"),
		);
		pages.set(
			slug + ".html",
			layout({
				slug,
				title,
				description,
				body: `
		<section class="directory changes">
		<h1>Changelog</h1>
		<nav aria-label="Changelog branch">
			<a href="changelog.html" ${pending ? 'aria-current="page"' : ""}>Dev</a>
			<a href="changelog-main.html" ${pending ? "" : 'aria-current="page"'}>Main</a>
		</nav>
		<p>${description}</p>
		${
			rows.length
				? `<div class="filters" hidden>
			<label>${icon("search")}<input type="search" aria-label="Search changes" placeholder="Search changes"></label>
			<span role="status"></span></div>${rows.map(row).join("")}`
				: "<p>No pending changes.</p>"
		}
		</section>`,
			}),
		);
	}
	return { dev, main };
}

export function changeLinks(name, changes) {
	if (!name) return "";
	const id = packageId(name);
	return [
		changes.dev.has(name)
			? `<a href="changelog.html#${id}">Dev changes</a>`
			: "",
		changes.main.has(name)
			? `<a href="changelog-main.html#${id}">Main changelog</a>`
			: "",
	]
		.filter(Boolean)
		.join(" · ");
}
