// Pure Markdown, YAML frontmatter, [[wikilink]], #tag, heading, and path utilities shared across server, worker, and web.

export interface ParsedFrontmatter {
	readonly raw: Record<string, string>;
	readonly title?: string;
	readonly description?: string;
	readonly noteType?: string;
	readonly tags: readonly string[];
	readonly aliases: readonly string[];
	readonly body: string;
	readonly hasFrontmatter: boolean;
}

export interface ExtractedLink {
	readonly raw: string;
	readonly target: string;
	readonly heading?: string;
	readonly alias?: string;
	readonly context: string;
	readonly kind: "wikilink" | "markdown";
}

export interface ExtractedHeading {
	readonly level: number;
	readonly text: string;
	readonly slug: string;
	readonly line: number;
}

export function normalizeNotePath(raw: string): string {
	const cleaned = raw
		.trim()
		.replaceAll("\\", "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "");
	const parts: string[] = [];
	for (const segment of cleaned.split("/")) {
		const part = segment.trim();
		if (!part || part === ".") continue;
		if (part === "..") {
			parts.pop();
			continue;
		}
		parts.push(part);
	}
	if (parts.length === 0) return "untitled.md";
	const last = parts[parts.length - 1]!;
	if (!/\.(md|markdown|txt)$/iu.test(last)) {
		parts[parts.length - 1] = `${last}.md`;
	}
	return parts.join("/");
}

function folderOfPath(path: string): string {
	const idx = path.lastIndexOf("/");
	return idx < 0 ? "" : path.slice(0, idx);
}

export function stemOfPath(path: string): string {
	const base = path.slice(path.lastIndexOf("/") + 1);
	return base.replace(/\.(md|markdown|txt)$/iu, "");
}

function formatLocalDate(date = new Date()): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function normalizeDailyDate(raw?: string): string {
	if (!raw || !raw.trim()) return formatLocalDate();
	const trimmed = raw.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
	const parsed = Date.parse(trimmed);
	if (Number.isFinite(parsed)) return formatLocalDate(new Date(parsed));
	throw new Error("Use a date formatted as YYYY-MM-DD");
}

export function dailyNotePath(folder: string, date: string): string {
	const cleanFolder = folder
		.trim()
		.replaceAll("\\", "/")
		.replace(/^\/+|\/+$/g, "");
	return normalizeNotePath(
		cleanFolder ? `${cleanFolder}/${date}.md` : `${date}.md`,
	);
}

export function resolveRelativePath(
	fromPath: string,
	relative: string,
): string {
	const clean = relative.split("#")[0]?.split("?")[0]?.trim() ?? "";
	if (!clean) return normalizeNotePath(fromPath);
	if (clean.startsWith("/")) return normalizeNotePath(clean);
	const dir = folderOfPath(fromPath);
	return normalizeNotePath(dir ? `${dir}/${clean}` : clean);
}

function unquote(value: string): string {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

function parseListValue(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		return trimmed
			.slice(1, -1)
			.split(",")
			.map((item) => unquote(item))
			.filter(Boolean);
	}
	if (trimmed.includes(",")) {
		return trimmed
			.split(",")
			.map((item) => unquote(item))
			.filter(Boolean);
	}
	const single = unquote(trimmed);
	return single ? [single] : [];
}

function normalizeTag(raw: string): string {
	return raw
		.trim()
		.replace(/^#+/, "")
		.toLowerCase()
		.replace(/[^a-z0-9/_-]+/g, "-")
		.replace(/^[-/]+|[-/]+$/g, "");
}

export function parseFrontmatter(content: string): ParsedFrontmatter {
	const normalized = content.replaceAll("\r\n", "\n");
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
	if (!match) {
		return {
			raw: {},
			tags: [],
			aliases: [],
			body: normalized,
			hasFrontmatter: false,
		};
	}

	const yaml = match[1] ?? "";
	const body = normalized.slice(match[0].length);
	const raw: Record<string, string> = {};
	const lists: Record<string, string[]> = {};
	let activeListKey: string | null = null;

	for (const line of yaml.split("\n")) {
		const listItem = /^\s*-\s+(.*)$/.exec(line);
		if (listItem && activeListKey) {
			const val = unquote(listItem[1] ?? "");
			if (val) {
				const arr = lists[activeListKey] ?? [];
				arr.push(val);
				lists[activeListKey] = arr;
				raw[activeListKey] = arr.join(", ");
			}
			continue;
		}
		const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!kv) {
			activeListKey = null;
			continue;
		}
		const key = kv[1]!.trim();
		const value = (kv[2] ?? "").trim();
		if (!value) {
			activeListKey = key;
			lists[key] = lists[key] ?? [];
		} else {
			activeListKey = null;
			if (value.startsWith("[") && value.endsWith("]")) {
				const parsed = parseListValue(value);
				lists[key] = parsed;
				raw[key] = parsed.join(", ");
			} else {
				raw[key] = unquote(value);
			}
		}
	}

	const tagCandidates = [
		...(lists["tags"] ?? (raw["tags"] ? parseListValue(raw["tags"]) : [])),
		...(lists["tag"] ?? (raw["tag"] ? parseListValue(raw["tag"]) : [])),
	];
	const tags = [...new Set(tagCandidates.map(normalizeTag).filter(Boolean))];

	const aliasCandidates = [
		...(lists["aliases"] ??
			(raw["aliases"] ? parseListValue(raw["aliases"]) : [])),
		...(lists["alias"] ?? (raw["alias"] ? parseListValue(raw["alias"]) : [])),
	];
	const aliases = [
		...new Set(aliasCandidates.map((a) => a.trim()).filter(Boolean)),
	];

	const title = raw["title"]?.trim() || undefined;
	const description = raw["description"]?.trim() || undefined;
	const noteType = raw["type"]?.trim().toLowerCase() || undefined;

	return {
		raw,
		...(title ? { title } : {}),
		...(description ? { description } : {}),
		...(noteType ? { noteType } : {}),
		tags,
		aliases,
		body,
		hasFrontmatter: true,
	};
}

function serializeYamlValue(key: string, value: string): string {
	if (key === "tags" || key === "aliases") {
		const items = parseListValue(value);
		if (items.length === 0) return "";
		return `${key}: [${items.map((item) => (item.includes(",") || item.includes(":") ? JSON.stringify(item) : item)).join(", ")}]`;
	}
	const trimmed = value.trim();
	if (!trimmed) return "";
	const needsQuote = /[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(trimmed);
	return `${key}: ${needsQuote ? JSON.stringify(trimmed) : trimmed}`;
}

export function updateFrontmatter(
	content: string,
	patch: Record<string, string | null>,
): string {
	const parsed = parseFrontmatter(content);
	const merged: Record<string, string> = { ...parsed.raw };
	for (const [key, value] of Object.entries(patch)) {
		if (value === null || value.trim() === "") {
			delete merged[key];
		} else {
			merged[key] = value.trim();
		}
	}
	const order = ["type", "title", "description", "tags", "aliases"];
	const keys = [
		...order.filter((k) => k in merged),
		...Object.keys(merged)
			.filter((k) => !order.includes(k))
			.sort(),
	];
	const lines = keys
		.map((k) => serializeYamlValue(k, merged[k]!))
		.filter(Boolean);
	if (lines.length === 0) return parsed.body.replace(/^\n+/, "");
	return `---\n${lines.join("\n")}\n---\n\n${parsed.body.replace(/^\n+/, "")}`;
}

/** Replace fenced code blocks and inline code spans with spaces while preserving line positions. */
function stripCode(body: string): string {
	const lines = body.split("\n");
	let fence: string | null = null;
	return lines
		.map((line) => {
			const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
			if (fenceMatch) {
				const marker = fenceMatch[1]![0]!;
				if (!fence) fence = marker;
				else if (fence === marker) fence = null;
				return "";
			}
			if (fence) return "";
			return line.replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
		})
		.join("\n");
}

export function extractTags(content: string): string[] {
	const fm = parseFrontmatter(content);
	const clean = stripCode(fm.body);
	const set = new Set<string>(fm.tags);
	const re = /(^|[\s([{-])#([A-Za-z][A-Za-z0-9/_-]{0,63})\b/gm;
	for (const match of clean.matchAll(re)) {
		const raw = match[2];
		if (!raw) continue;
		// Skip hex colors like #ff00aa or pure digits.
		if (
			/^[0-9a-f]{3,8}$/i.test(raw) &&
			!raw.includes("/") &&
			!raw.includes("-")
		) {
			continue;
		}
		const tag = normalizeTag(raw);
		if (tag) set.add(tag);
	}
	return [...set].sort();
}

export function extractLinks(content: string): ExtractedLink[] {
	const fm = parseFrontmatter(content);
	const bodyLines = fm.body.split("\n");
	const cleanLines = stripCode(fm.body).split("\n");
	const links: ExtractedLink[] = [];

	for (let i = 0; i < cleanLines.length; i++) {
		const clean = cleanLines[i] ?? "";
		const context = (bodyLines[i] ?? "").trim().slice(0, 220);

		// Obsidian [[target#heading|alias]] and ![[embed]]
		for (const match of clean.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
			const inner = (match[1] ?? "").trim();
			if (!inner) continue;
			const pipeIdx = inner.indexOf("|");
			const targetPart = (
				pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner
			).trim();
			const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;
			const hashIdx = targetPart.indexOf("#");
			const target = (
				hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart
			).trim();
			const heading =
				hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : undefined;
			if (!target) continue;
			links.push({
				raw: inner,
				target,
				...(heading ? { heading } : {}),
				...(alias ? { alias } : {}),
				context,
				kind: "wikilink",
			});
		}

		// Relative Markdown links [label](other.md) (matches Disca's vault conventions!)
		for (const match of clean.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
			const label = (match[1] ?? "").trim();
			const href = (match[2] ?? "").trim();
			if (!href || /^(https?:|mailto:|#)/i.test(href)) continue;
			if (!/\.(md|markdown|txt)(#.*)?$/i.test(href)) continue;
			const hashIdx = href.indexOf("#");
			const target = (hashIdx >= 0 ? href.slice(0, hashIdx) : href).trim();
			const heading = hashIdx >= 0 ? href.slice(hashIdx + 1).trim() : undefined;
			if (!target) continue;
			links.push({
				raw: target,
				target,
				...(heading ? { heading } : {}),
				...(label ? { alias: label } : {}),
				context,
				kind: "markdown",
			});
		}
	}

	return links;
}

export function extractHeadings(content: string): ExtractedHeading[] {
	const fm = parseFrontmatter(content);
	const cleanLines = stripCode(fm.body).split("\n");
	const headings: ExtractedHeading[] = [];
	const seen = new Map<string, number>();

	for (let i = 0; i < cleanLines.length; i++) {
		const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(cleanLines[i] ?? "");
		if (!m) continue;
		const level = m[1]!.length;
		const text = m[2]!.trim();
		const baseSlug =
			text
				.toLowerCase()
				.replace(/[^a-z0-9\s-]/g, "")
				.trim()
				.replace(/\s+/g, "-") || "section";
		const count = seen.get(baseSlug) ?? 0;
		seen.set(baseSlug, count + 1);
		headings.push({
			level,
			text,
			slug: count === 0 ? baseSlug : `${baseSlug}-${count}`,
			line: i + 1,
		});
	}

	return headings;
}

export function deriveTitle(path: string, content: string): string {
	const fm = parseFrontmatter(content);
	if (fm.title) return fm.title;
	const heading = extractHeadings(content).find((h) => h.level === 1);
	if (heading) return heading.text;
	const stem = stemOfPath(path);
	return stem.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function deriveDescription(content: string): string {
	const fm = parseFrontmatter(content);
	if (fm.description) return fm.description;
	for (const line of fm.body.split("\n")) {
		const trimmed = line.trim();
		if (
			!trimmed ||
			trimmed.startsWith("#") ||
			trimmed.startsWith("```") ||
			trimmed.startsWith("---")
		) {
			continue;
		}
		return trimmed
			.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
			.replace(/\[\[([^\]]+)\]\]/g, "$1")
			.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
			.replace(/[*_`~]/g, "")
			.slice(0, 180);
	}
	return "";
}

export function buildExcerpt(
	content: string,
	query: string,
	maxLen = 220,
): string {
	const fm = parseFrontmatter(content);
	const text = fm.body.replace(/\s+/g, " ").trim();
	if (!text) return "";
	const q = query.trim().toLowerCase();
	if (!q) return text.slice(0, maxLen) + (text.length > maxLen ? "…" : "");
	const lower = text.toLowerCase();
	let idx = lower.indexOf(q);
	if (idx < 0) {
		const words = q.split(/\s+/).filter(Boolean);
		for (const word of words) {
			const pos = lower.indexOf(word);
			if (pos >= 0) {
				idx = pos;
				break;
			}
		}
	}
	if (idx < 0) return text.slice(0, maxLen) + (text.length > maxLen ? "…" : "");
	const start = Math.max(0, idx - 60);
	const end = Math.min(text.length, start + maxLen);
	return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export function applyNoteEdits(
	content: string,
	edits: readonly { readonly old: string; readonly new: string }[],
): string {
	let next = content;
	for (let i = 0; i < edits.length; i++) {
		const { old: target, new: replacement } = edits[i]!;
		const first = next.indexOf(target);
		if (first < 0) {
			throw new Error(`Edit #${i + 1}: target text not found in note`);
		}
		if (next.indexOf(target, first + 1) >= 0) {
			throw new Error(
				`Edit #${i + 1}: target text matches multiple places; include more surrounding context`,
			);
		}
		next =
			next.slice(0, first) + replacement + next.slice(first + target.length);
	}
	return next;
}

export function rewriteWikilinks(
	content: string,
	oldPath: string,
	newPath: string,
): string {
	const oldStem = stemOfPath(oldPath);
	const newStem = stemOfPath(newPath);
	const oldNoExt = oldPath.replace(/\.(md|markdown|txt)$/iu, "");
	const newNoExt = newPath.replace(/\.(md|markdown|txt)$/iu, "");
	return content.replace(
		/(!?\[\[)([^\]\n]+)(\]\])/g,
		(full, open, inner, close) => {
			const pipeIdx = inner.indexOf("|");
			const targetPart = (
				pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner
			).trim();
			const suffix = pipeIdx >= 0 ? inner.slice(pipeIdx) : "";
			const hashIdx = targetPart.indexOf("#");
			const target = (
				hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart
			).trim();
			const heading = hashIdx >= 0 ? targetPart.slice(hashIdx) : "";
			const lowered = target.toLowerCase();
			if (
				lowered === oldPath.toLowerCase() ||
				lowered === oldNoExt.toLowerCase()
			) {
				return `${open}${newNoExt}${heading}${suffix}${close}`;
			}
			if (lowered === oldStem.toLowerCase()) {
				return `${open}${newStem}${heading}${suffix}${close}`;
			}
			return full;
		},
	);
}

export function defaultDailyTemplate(date: string): string {
	return [
		"---",
		"type: daily",
		`title: ${date}`,
		"tags: [daily]",
		"---",
		"",
		`# ${date}`,
		"",
		"## Notes",
		"",
		"- ",
		"",
	].join("\n");
}
