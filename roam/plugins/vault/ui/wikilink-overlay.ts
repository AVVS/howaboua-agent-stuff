// Non-destructive wikilink overlay over Roam's native DocumentView using CSS Custom Highlights.
// Zero DOM mutations inside [data-markdown-documents-text], so native Comment ranges and React reconciliation stay intact.
import { type RefObject, useEffect, useRef } from "react";
import type { OutgoingLink } from "../contract.ts";

const RESOLVED_HL = "howaboua-vault-wikilink";
const GHOST_HL = "howaboua-vault-wikilink-ghost";
const WIKILINK_RE = /(!)?\[\[([^\]\n]+)\]\]/g;
const SKIP_TAGS = new Set(["CODE", "PRE", "A", "BUTTON", "SCRIPT", "STYLE"]);

export interface WikilinkSpan {
	readonly range: Range;
	readonly targetRaw: string;
	readonly subpath?: string;
	readonly targetId: string | null;
	readonly resolved: boolean;
	readonly isEmbed: boolean;
}

function parseWikilinkInner(inner: string): {
	targetRaw: string;
	subpath?: string;
} {
	const pipeIdx = inner.indexOf("|");
	const ref = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
	const hashIdx = ref.indexOf("#");
	if (hashIdx >= 0) {
		const targetRaw = ref.slice(0, hashIdx).trim();
		const subpath = ref.slice(hashIdx + 1).trim();
		return subpath ? { targetRaw, subpath } : { targetRaw };
	}
	return { targetRaw: ref };
}

function shouldSkipTextNode(node: Text, stopAt: Element): boolean {
	let cur: Node | null = node.parentNode;
	while (cur && cur !== stopAt) {
		if (cur instanceof Element && SKIP_TAGS.has(cur.tagName)) return true;
		cur = cur.parentNode;
	}
	return false;
}

function collectWikilinkSpans(
	root: HTMLElement,
	outgoing: readonly OutgoingLink[],
	currentNoteId: string,
): WikilinkSpan[] {
	const textRoot = root.querySelector<HTMLElement>(
		"[data-markdown-documents-text]",
	);
	if (!textRoot) return [];

	const byTarget = new Map<string, OutgoingLink>();
	for (const link of outgoing) {
		const rawKey = link.targetRaw.trim().toLowerCase();
		if (rawKey && !byTarget.has(rawKey)) byTarget.set(rawKey, link);
		const hashIdx = rawKey.indexOf("#");
		if (hashIdx > 0) {
			const baseKey = rawKey.slice(0, hashIdx).trim();
			if (baseKey && !byTarget.has(baseKey)) byTarget.set(baseKey, link);
		}
	}

	const spans: WikilinkSpan[] = [];
	const doc = textRoot.ownerDocument;
	const walker = doc.createTreeWalker(textRoot, NodeFilter.SHOW_TEXT);

	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const textNode = node as Text;
		if (shouldSkipTextNode(textNode, textRoot)) continue;
		const text = textNode.nodeValue ?? "";
		if (!text.includes("[[")) continue;

		WIKILINK_RE.lastIndex = 0;
		for (
			let match = WIKILINK_RE.exec(text);
			match !== null;
			match = WIKILINK_RE.exec(text)
		) {
			const inner = match[2] ?? "";
			const { targetRaw, subpath } = parseWikilinkInner(inner);
			if (!targetRaw && !subpath) continue;

			const range = doc.createRange();
			range.setStart(textNode, match.index);
			range.setEnd(textNode, match.index + match[0].length);

			const isEmbed = Boolean(match[1]);
			if (!targetRaw && subpath) {
				spans.push({
					range,
					targetRaw: "",
					subpath,
					targetId: currentNoteId,
					resolved: true,
					isEmbed,
				});
				continue;
			}

			const fullKey = subpath
				? `${targetRaw}#${subpath}`.toLowerCase()
				: targetRaw.toLowerCase();
			const entry =
				byTarget.get(fullKey) ?? byTarget.get(targetRaw.toLowerCase());
			const resolved = Boolean(entry?.resolved && entry.targetId);
			spans.push({
				range,
				targetRaw,
				...(subpath ? { subpath } : {}),
				targetId: entry?.targetId ?? null,
				resolved,
				isEmbed,
			});
		}
	}

	return spans;
}

export function hitTestWikilink(
	spans: readonly WikilinkSpan[],
	clientX: number,
	clientY: number,
): WikilinkSpan | null {
	for (const span of spans) {
		const rects = span.range.getClientRects();
		for (let i = 0; i < rects.length; i++) {
			const r = rects[i]!;
			if (
				r.width > 0 &&
				r.height > 0 &&
				clientX >= r.left &&
				clientX <= r.right &&
				clientY >= r.top &&
				clientY <= r.bottom
			) {
				return span;
			}
		}
	}
	return null;
}

function registerHighlights(
	name: string,
	ranges: readonly Range[],
): () => void {
	if (
		ranges.length === 0 ||
		typeof CSS === "undefined" ||
		!("highlights" in CSS)
	) {
		return () => {};
	}
	const hl = CSS.highlights.get(name) ?? new Highlight();
	CSS.highlights.set(name, hl);
	for (const r of ranges) hl.add(r);
	return () => {
		for (const r of ranges) hl.delete(r);
		if (hl.size === 0 && CSS.highlights.get(name) === hl) {
			CSS.highlights.delete(name);
		}
	};
}

export function useDocumentWikilinkOverlay({
	containerRef,
	outgoing,
	noteId,
	onExitEdit,
}: {
	readonly containerRef: RefObject<HTMLElement | null>;
	readonly outgoing: readonly OutgoingLink[];
	readonly noteId: string;
	readonly onExitEdit: () => void;
}): RefObject<readonly WikilinkSpan[]> {
	const spansRef = useRef<readonly WikilinkSpan[]>([]);
	const onExitEditRef = useRef(onExitEdit);

	useEffect(() => {
		onExitEditRef.current = onExitEdit;
	}, [onExitEdit]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		let clearResolved = () => {};
		let clearGhost = () => {};
		let wasEditing = Boolean(
			container.querySelector("[data-markdown-documents-editing]"),
		);

		const sync = () => {
			clearResolved();
			clearGhost();
			clearResolved = () => {};
			clearGhost = () => {};

			const isEditing = Boolean(
				container.querySelector("[data-markdown-documents-editing]"),
			);
			if (wasEditing && !isEditing) {
				onExitEditRef.current();
			}
			wasEditing = isEditing;

			if (isEditing) {
				spansRef.current = [];
				return;
			}

			const spans = collectWikilinkSpans(container, outgoing, noteId);
			spansRef.current = spans;
			const resolvedRanges: Range[] = [];
			const ghostRanges: Range[] = [];
			for (const span of spans) {
				if (span.resolved) resolvedRanges.push(span.range);
				else ghostRanges.push(span.range);
			}
			clearResolved = registerHighlights(RESOLVED_HL, resolvedRanges);
			clearGhost = registerHighlights(GHOST_HL, ghostRanges);
		};

		sync();
		const observer = new MutationObserver(sync);
		observer.observe(container, {
			childList: true,
			subtree: true,
			characterData: true,
		});

		return () => {
			observer.disconnect();
			clearResolved();
			clearGhost();
			spansRef.current = [];
		};
	}, [containerRef, noteId, outgoing]);

	return spansRef;
}
