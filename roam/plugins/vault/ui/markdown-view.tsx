// Safe Obsidian-flavored Markdown renderer with clickable [[wikilinks]], #tags, callouts, tables, and task lists.
import { Fragment, type ReactNode, useMemo } from "react";
import type { OutgoingLink } from "../contract.ts";
import { parseFrontmatter } from "../markdown.ts";
import styles from "./vault.module.css";

interface MarkdownViewProps {
	readonly content: string;
	readonly outgoing?: readonly OutgoingLink[];
	readonly onOpenLink?: (targetRaw: string, targetId: string | null) => void;
	readonly onSelectTag?: (tag: string) => void;
}

type Block =
	| { kind: "heading"; level: number; text: string; slug: string }
	| { kind: "code"; lang: string; code: string }
	| { kind: "callout"; variant: string; title: string; lines: string[] }
	| { kind: "blockquote"; lines: string[] }
	| { kind: "hr" }
	| {
			kind: "list";
			ordered: boolean;
			items: { text: string; checked?: boolean }[];
	  }
	| { kind: "table"; headers: string[]; rows: string[][] }
	| { kind: "paragraph"; text: string };

function parseBlocks(body: string): Block[] {
	const lines = body.split("\n");
	const blocks: Block[] = [];
	const seenSlugs = new Map<string, number>();
	let i = 0;

	const makeSlug = (text: string) => {
		const base =
			text
				.toLowerCase()
				.replace(/[^a-z0-9\s-]/g, "")
				.trim()
				.replace(/\s+/g, "-") || "section";
		const count = seenSlugs.get(base) ?? 0;
		seenSlugs.set(base, count + 1);
		return count === 0 ? base : `${base}-${count}`;
	};

	while (i < lines.length) {
		const line = lines[i] ?? "";
		if (!line.trim()) {
			i++;
			continue;
		}

		// Fenced code block
		const fence = /^(`{3,}|~{3,})\s*([^\s]*)/.exec(line.trim());
		if (fence) {
			const marker = fence[1]![0]!;
			const lang = fence[2] ?? "";
			const codeLines: string[] = [];
			i++;
			while (
				i < lines.length &&
				!lines[i]!.trim().startsWith(marker.repeat(3))
			) {
				codeLines.push(lines[i]!);
				i++;
			}
			if (i < lines.length) i++;
			blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
			continue;
		}

		// Heading
		const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
		if (heading) {
			const text = heading[2]!.trim();
			blocks.push({
				kind: "heading",
				level: heading[1]!.length,
				text,
				slug: makeSlug(text),
			});
			i++;
			continue;
		}

		// Horizontal rule
		if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
			blocks.push({ kind: "hr" });
			i++;
			continue;
		}

		// Callout or blockquote
		if (line.trimStart().startsWith(">")) {
			const quoteLines: string[] = [];
			while (i < lines.length && (lines[i] ?? "").trimStart().startsWith(">")) {
				quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
				i++;
			}
			const first = quoteLines[0] ?? "";
			const callout = /^\[!([A-Za-z]+)\]\s*(.*)$/.exec(first.trim());
			if (callout) {
				const variant = callout[1]!.toLowerCase();
				const title = callout[2]?.trim() || callout[1]!.toUpperCase();
				blocks.push({
					kind: "callout",
					variant,
					title,
					lines: quoteLines.slice(1),
				});
			} else {
				blocks.push({ kind: "blockquote", lines: quoteLines });
			}
			continue;
		}

		// Markdown table
		if (
			line.includes("|") &&
			i + 1 < lines.length &&
			/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)
		) {
			const splitRow = (raw: string) =>
				raw
					.trim()
					.replace(/^\||\|$/g, "")
					.split("|")
					.map((c) => c.trim());
			const headers = splitRow(line);
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
				rows.push(splitRow(lines[i]!));
				i++;
			}
			blocks.push({ kind: "table", headers, rows });
			continue;
		}

		// Unordered or ordered list
		const ulMatch = /^\s*[-*+]\s+(.*)$/.exec(line);
		const olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);
		if (ulMatch || olMatch) {
			const ordered = Boolean(olMatch);
			const items: { text: string; checked?: boolean }[] = [];
			while (i < lines.length) {
				const m = ordered
					? /^\s*\d+\.\s+(.*)$/.exec(lines[i]!)
					: /^\s*[-*+]\s+(.*)$/.exec(lines[i]!);
				if (!m) break;
				const rawItem = m[1]!;
				const task = /^\[([ xX])\]\s+(.*)$/.exec(rawItem);
				if (task) {
					items.push({
						text: task[2]!,
						checked: task[1]!.toLowerCase() === "x",
					});
				} else {
					items.push({ text: rawItem });
				}
				i++;
			}
			blocks.push({ kind: "list", ordered, items });
			continue;
		}

		// Paragraph
		const paraLines: string[] = [line];
		i++;
		while (
			i < lines.length &&
			lines[i]!.trim() &&
			!/^(#{1,6}\s|```|~~~|>|\s*[-*+]\s|\s*\d+\.\s|(\*{3,}|-{3,}|_{3,})\s*$)/.test(
				lines[i]!,
			)
		) {
			paraLines.push(lines[i]!);
			i++;
		}
		blocks.push({ kind: "paragraph", text: paraLines.join("\n") });
	}

	return blocks;
}

const INLINE_TOKEN =
	/(!?\[\[[^\]\n]+\]\]|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\)|(?:^|(?<=[\s([{-]))#[A-Za-z][A-Za-z0-9/_-]{0,63}\b)/g;

function renderInline(
	text: string,
	resolvedMap: ReadonlyMap<string, OutgoingLink>,
	onOpenLink?: (targetRaw: string, targetId: string | null) => void,
	onSelectTag?: (tag: string) => void,
): ReactNode[] {
	const nodes: ReactNode[] = [];
	let lastIndex = 0;
	let key = 0;

	for (const match of text.matchAll(INLINE_TOKEN)) {
		const index = match.index ?? 0;
		const token = match[0]!;
		if (index > lastIndex) {
			nodes.push(text.slice(lastIndex, index));
		}

		if (token.startsWith("[[") || token.startsWith("![[")) {
			const inner = token
				.replace(/^!?\[\[/, "")
				.replace(/\]\]$/, "")
				.trim();
			const pipeIdx = inner.indexOf("|");
			const targetPart = (
				pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner
			).trim();
			const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;
			const hashIdx = targetPart.indexOf("#");
			const target = (
				hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart
			).trim();
			const linkInfo = resolvedMap.get(target.toLowerCase());
			const resolved = linkInfo?.resolved ?? false;
			const display = alias || linkInfo?.targetTitle || target;
			nodes.push(
				<button
					className={
						resolved ? styles["wikiLink"] : styles["wikiLinkUnresolved"]
					}
					key={key++}
					onClick={() => onOpenLink?.(target, linkInfo?.targetId ?? null)}
					title={
						resolved ? (linkInfo?.targetPath ?? target) : `Create "${target}"`
					}
					type="button"
				>
					{display}
				</button>,
			);
		} else if (token.startsWith("`")) {
			nodes.push(
				<code className={styles["inlineCode"]} key={key++}>
					{token.slice(1, -1)}
				</code>,
			);
		} else if (token.startsWith("**")) {
			nodes.push(
				<strong key={key++}>
					{renderInline(
						token.slice(2, -2),
						resolvedMap,
						onOpenLink,
						onSelectTag,
					)}
				</strong>,
			);
		} else if (token.startsWith("~~")) {
			nodes.push(<del key={key++}>{token.slice(2, -2)}</del>);
		} else if (token.startsWith("*")) {
			nodes.push(
				<em key={key++}>
					{renderInline(
						token.slice(1, -1),
						resolvedMap,
						onOpenLink,
						onSelectTag,
					)}
				</em>,
			);
		} else if (token.startsWith("[")) {
			const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
			if (m) {
				const label = m[1]!;
				const href = m[2]!;
				if (/^(https?:|mailto:)/i.test(href)) {
					nodes.push(
						<a
							className={styles["externalLink"]}
							href={href}
							key={key++}
							rel="noreferrer noopener"
							target="_blank"
						>
							{label}
						</a>,
					);
				} else if (/\.(md|markdown|txt)(#.*)?$/i.test(href)) {
					const target = href.split("#")[0]!;
					const linkInfo = resolvedMap.get(target.toLowerCase());
					const resolved = linkInfo?.resolved ?? false;
					nodes.push(
						<button
							className={
								resolved ? styles["wikiLink"] : styles["wikiLinkUnresolved"]
							}
							key={key++}
							onClick={() => onOpenLink?.(target, linkInfo?.targetId ?? null)}
							type="button"
						>
							{label}
						</button>,
					);
				} else {
					nodes.push(token);
				}
			}
		} else if (token.startsWith("#")) {
			const tag = token.slice(1).toLowerCase();
			nodes.push(
				<button
					className={styles["inlineTag"]}
					key={key++}
					onClick={() => onSelectTag?.(tag)}
					type="button"
				>
					#{tag}
				</button>,
			);
		} else {
			nodes.push(token);
		}
		lastIndex = index + token.length;
	}

	if (lastIndex < text.length) {
		nodes.push(text.slice(lastIndex));
	}
	return nodes;
}

export function MarkdownView({
	content,
	outgoing,
	onOpenLink,
	onSelectTag,
}: MarkdownViewProps) {
	const { blocks, resolvedMap } = useMemo(() => {
		const fm = parseFrontmatter(content);
		const map = new Map<string, OutgoingLink>();
		for (const link of outgoing ?? []) {
			map.set(link.targetRaw.toLowerCase(), link);
		}
		return { blocks: parseBlocks(fm.body), resolvedMap: map };
	}, [content, outgoing]);

	return (
		<div className={styles["markdownBody"]}>
			{blocks.map((block, idx) => {
				switch (block.kind) {
					case "heading": {
						const contentNode = renderInline(
							block.text,
							resolvedMap,
							onOpenLink,
							onSelectTag,
						);
						if (block.level === 1) {
							return (
								<h1 id={block.slug} key={idx}>
									{contentNode}
								</h1>
							);
						}
						if (block.level === 2) {
							return (
								<h2 id={block.slug} key={idx}>
									{contentNode}
								</h2>
							);
						}
						if (block.level === 3) {
							return (
								<h3 id={block.slug} key={idx}>
									{contentNode}
								</h3>
							);
						}
						return (
							<h4 id={block.slug} key={idx}>
								{contentNode}
							</h4>
						);
					}
					case "code":
						return (
							<pre className={styles["codeBlock"]} key={idx}>
								{block.lang ? (
									<span className={styles["codeLang"]}>{block.lang}</span>
								) : null}
								<code>{block.code}</code>
							</pre>
						);
					case "callout":
						return (
							<aside
								className={styles["callout"]}
								data-callout={block.variant}
								key={idx}
							>
								<div className={styles["calloutTitle"]}>{block.title}</div>
								<div className={styles["calloutBody"]}>
									{block.lines.map((l, li) => (
										<p key={li}>
											{renderInline(l, resolvedMap, onOpenLink, onSelectTag)}
										</p>
									))}
								</div>
							</aside>
						);
					case "blockquote":
						return (
							<blockquote className={styles["blockquote"]} key={idx}>
								{block.lines.map((l, li) => (
									<p key={li}>
										{renderInline(l, resolvedMap, onOpenLink, onSelectTag)}
									</p>
								))}
							</blockquote>
						);
					case "hr":
						return <hr className={styles["hr"]} key={idx} />;
					case "list": {
						const ListTag = block.ordered ? "ol" : "ul";
						return (
							<ListTag className={styles["mdList"]} key={idx}>
								{block.items.map((item, li) => (
									<li key={li}>
										{item.checked !== undefined ? (
											<input
												checked={item.checked}
												className={styles["taskBox"]}
												readOnly
												type="checkbox"
											/>
										) : null}
										<span>
											{renderInline(
												item.text,
												resolvedMap,
												onOpenLink,
												onSelectTag,
											)}
										</span>
									</li>
								))}
							</ListTag>
						);
					}
					case "table":
						return (
							<div className={styles["tableWrap"]} key={idx}>
								<table className={styles["mdTable"]}>
									<thead>
										<tr>
											{block.headers.map((h, hi) => (
												<th key={hi}>
													{renderInline(
														h,
														resolvedMap,
														onOpenLink,
														onSelectTag,
													)}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{block.rows.map((row, ri) => (
											<tr key={ri}>
												{row.map((cell, ci) => (
													<td key={ci}>
														{renderInline(
															cell,
															resolvedMap,
															onOpenLink,
															onSelectTag,
														)}
													</td>
												))}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						);
					case "paragraph": {
						const parts = block.text.split("\n");
						return (
							<p key={idx}>
								{parts.map((part, pi) => (
									<Fragment key={pi}>
										{pi > 0 ? <br /> : null}
										{renderInline(part, resolvedMap, onOpenLink, onSelectTag)}
									</Fragment>
								))}
							</p>
						);
					}
				}
			})}
		</div>
	);
}
