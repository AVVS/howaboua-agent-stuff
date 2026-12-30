import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, extname } from "node:path";
import {
	invalid,
	type Reference,
	type Context,
	type SessionId,
	type Source,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	makeThing,
	thingIdFor,
	type Things,
} from "@earendil-works/pi-roam/v1/server";
import { discaPlugin } from "../plugin.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const date = (at: number) => new Date(at).toISOString().slice(0, 10);
function dreamName(day: string, title: string) {
	const label = Array.from(title.trim()).slice(0, 70).join("");
	return "Dream: " + day + (label ? " · " + label : "");
}

export async function saveDream(
	things: Reference<typeof Things>,
	session: SessionId,
	spell: string,
	markdown: string,
	ctx: Context,
) {
	if (!markdown.trim()) throw invalid("args", "Empty dream.");
	const id = hash(spell);
	const made = await makeThing(
		things,
		DocumentKind,
		{
			workspace: session as unknown as WorkspaceId,
			name: dreamName(
				date(Date.now()),
				markdown.match(/^# +(.+)$/m)?.[1] ?? "",
			),
			input: { markdown },
			by: { kind: "plugin", plugin: discaPlugin.name },
			key: discaPlugin.id("dream") + ":" + session + ":" + id,
		},
		ctx,
	);
	return made.thing;
}

const formats = new Set([
	".md",
	".markdown",
	".txt",
	".html",
	".htm",
	".svg",
	".js",
]);
const maxBytes = 1024 * 1024;

async function* files(folder: string) {
	if (!isAbsolute(folder))
		throw invalid("args", "Give the full home folder path.");
	const home = await realpath(folder);
	for (const parent of [".disca", "vault"]) {
		const root = resolve(home, parent, "dreams");
		const actual = await realpath(root).catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return undefined;
				throw error;
			},
		);
		if (!actual) continue;
		if (actual !== root)
			throw invalid("args", "Dream folders must not be symbolic links.");
		for (const entry of await readdir(root, { withFileTypes: true })) {
			const path = join(root, entry.name);
			const ext = extname(entry.name).toLowerCase();
			if (!entry.isFile() || !formats.has(ext)) {
				yield null;
				continue;
			}
			const info = await lstat(path);
			if (!info.isFile() || info.size > maxBytes || !info.size) {
				yield null;
				continue;
			}
			const text = await readFile(path, "utf8");
			if (!text.trim() || text.includes("\0") || text.includes("\uFFFD")) {
				yield null;
				continue;
			}
			const day =
				entry.name.match(/^\d{4}-\d{2}-\d{2}(?!\d)/)?.[0] ?? date(info.mtimeMs);
			// Preserve source, never execute imported toys.
			const markdown = [".md", ".markdown", ".txt"].includes(ext)
				? text
				: text.replace(/^/gm, "    ");
			if (Buffer.byteLength(markdown) > 2 * maxBytes) {
				yield null;
				continue;
			}
			const title = entry.name
				.slice(0, -ext.length)
				.replace(/^\d{4}-\d{2}-\d{2}/, "")
				.replace(/[-_\s]+/g, " ");
			yield { day, title, markdown, id: hash(text) };
		}
	}
}

export async function importDreams(
	things: Reference<typeof Things>,
	session: SessionId,
	folder: string,
	by: Source,
	checkHome: () => void,
	ctx: Context,
) {
	const pi = await things.pi({}, ctx);
	let imported = 0,
		skipped = 0;
	for await (const file of files(folder)) {
		if (!file) {
			skipped++;
			continue;
		}
		const { id, day, title, markdown } = file;
		const key = discaPlugin.id("imported-dream") + ":" + session + ":" + id;
		if (
			(await things.nameOf(
				{ thing: thingIdFor(pi, DocumentKind, key) },
				ctx,
			)) !== null
		) {
			skipped++;
			continue;
		}
		checkHome();
		await makeThing(
			things,
			DocumentKind,
			{
				workspace: session as unknown as WorkspaceId,
				name: dreamName(day, title),
				input: { markdown },
				by,
				key,
			},
			ctx,
		);
		imported++;
	}
	return { imported, skipped };
}
