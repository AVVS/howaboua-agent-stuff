import {
	cpSync,
	existsSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import catalog from "./catalog.json";
import { topics } from "./contents.mjs";
import { home, article, figure } from "./templates.mjs";
import { directory } from "./directory.mjs";

const root = import.meta.dir;
process.chdir(resolve(root, ".."));
const dist = join(root, "dist");
const images = new Map();
for (const name of readdirSync(join(root, "public/images"))) {
	const path = join(root, "public/images", name);
	images.set(
		name.replace(/\.webp$/, ""),
		await new Bun.Image(Bun.file(path)).metadata(),
	);
}

function plain(html) {
	return html
		.replace(/<[^>]+>/g, " ")
		.replaceAll("&amp;", "&")
		.replaceAll("&#39;", "'")
		.replaceAll("&quot;", '"')
		.replace(/\s+/g, " ")
		.trim();
}

const search = [];
function chapter(slug) {
	const source = readFileSync(join(root, "chapters", slug + ".md"), "utf8");
	const [, title, body] = source.match(/^# (.+)\n\n([\s\S]+)/);
	const html = Bun.markdown
		.html(body, { headings: { ids: true } })
		.replace(
			/<p><img src="images\/([\w-]+)\.webp" alt="([^"]*)" \/><\/p>/g,
			(_, file, alt) => {
				if (!images.has(file)) throw new Error("Missing image: " + file);
				return figure({
					file,
					alt: plain(alt),
					caption: alt,
					...images.get(file),
				});
			},
		);
	const description = plain(html.split("</p>")[0]);
	const url = slug + ".html";
	search.push({ title, section: topics[slug], text: description, url });
	const headings = [];
	for (const [, id, label, section] of html.matchAll(
		/<h2 id="([^"]+)">(.+?)<\/h2>([\s\S]*?)(?=<h2 |$)/g,
	)) {
		headings.push({ id, label });
		search.push({
			title: plain(label),
			section: topics[slug],
			text: plain(section),
			url: url + "#" + id,
		});
	}
	if (!headings.length) throw new Error("No sections found for " + slug);
	const related = catalog.filter((item) => item.chapter === slug);
	return article({ slug, title, description, html, headings, related });
}

const pages = new Map([["index.html", home(images)]]);
for (const slug of Object.keys(topics))
	pages.set(slug + ".html", chapter(slug));
pages.set("directory.html", directory(search));

for (const [path, html] of pages) {
	const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
	if (new Set(ids).size !== ids.length)
		throw new Error("Duplicate id on " + path);
	for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
		if (
			href.startsWith("https:") ||
			(href !== "./" && existsSync(join(root, "public", href)))
		)
			continue;
		const [file, hash] = href.split("#");
		const target = pages.get(file === "./" ? "index.html" : file || path);
		if (!target || (hash && !target.includes(` id="${hash}"`)))
			throw new Error(`${path}: broken link to ${href}`);
	}
}

rmSync(dist, { force: true, recursive: true });
cpSync(join(root, "public"), dist, { recursive: true });
for (const [path, html] of pages)
	writeFileSync(join(dist, path), html.replace(/[\t ]+$/gm, ""));
writeFileSync(join(dist, "search.json"), JSON.stringify(search));
console.log(
	`Built ${pages.size} pages and ${search.length} search entries in guide/dist.`,
);
