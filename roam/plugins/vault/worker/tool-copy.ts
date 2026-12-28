import type { DefaultWriteScope, VaultSwitch } from "../contract.ts";

export const DESCRIPTION =
	"Curated knowledge vault with [[wikilinks]], #headings, ^blocks, transclusion, diagnostics, daily notes, graph and spatial canvases. Call {} for actions.";

export const STANDING =
	"vault: curated linked notes, daily notes, diagnostics and canvases. {}→actions+args. Keep durable linked knowledge here; use [[wikilinks]], ^blocks and frontmatter.";

export function formatDiscovery(
	disabled: ReadonlySet<string>,
	defaultScope: DefaultWriteScope,
	dailyFolder: string,
): string {
	const enabled = (sw: VaultSwitch) => !disabled.has(sw);
	const lines: string[] = [
		`vault actions (default write scope: ${defaultScope}; daily folder: ${dailyFolder}):`,
	];
	if (enabled("read")) {
		lines.push(
			'- list({ space?: "here"|"global"|"all"|<id>, include_connected?: true }): notes, spaces, tags and types',
			"- read({ id? | path?, space? }): full note markdown, frontmatter, outgoing links and backlinks",
			"- search({ query, space?, tag?, type?, limit? }): search titles, aliases, tags and body",
			"- graph({ space?, center_note_id?, depth?: 1..3, include_ghosts?: true, include_orphans?: true }): graph summary, hubs, orphans and links",
			"- diagnose({ id? | path?, space? }): broken note links, missing #Headings and missing ^block-ids with vault usage counts",
			"- unlinked_mentions({ id? | path?, space? }): plain-text mentions of a note's title or aliases not yet wrapped in [[...]]",
			'- complete({ query, mode?: "link"|"tag", from_note_id?, space? }): completions for notes, [[Note#Heading]], [[Note#^block]], #tags and natural daily dates',
			"- embed({ target, subpath?, from_note_id?, space? }): extract a transcluded note, #Heading section or ^block-id",
		);
	}
	if (enabled("write")) {
		lines.push(
			"- write({ path, content, space?, pinned? }): create or replace a note (auto-indexes frontmatter, #tags, [[wikilinks]], ^blocks)",
			"- edit({ id? | path?, space?, edits: [{ old, new }] }): exact text replacements",
			"- append({ id? | path?, space?, text }): append markdown to an existing note",
			'- daily({ date?: "YYYY-MM-DD"|"today"|"tomorrow"|"next friday"|"in 3 days", space?, append? }): open, create or append to a daily note',
			"- link_mention({ source_id, target_id, line, matched_text }): wrap an unlinked mention in [[Target]]",
		);
	}
	if (enabled("delete")) {
		lines.push("- delete({ id? | path?, space? }): delete a note");
	}
	if (enabled("canvas")) {
		lines.push(
			"- canvas_list({ space? }): list spatial canvases",
			"- canvas_read({ canvas_id }): read nodes, edges and viewport",
			"- canvas_save({ canvas_id?, name, space?, nodes, edges, viewport? }): create or update a spatial canvas",
			"- canvas_delete({ canvas_id }): delete a spatial canvas",
		);
	}
	lines.push(
		'Conventions: space defaults to "here" for reads/writes (or "global" when configured). Link concepts with [[Note Title]], [[Note#Heading]], [[Note#^block-id]], or transclude with ![[Note#Heading]]. Start notes with YAML frontmatter (type, title, description, tags, aliases).',
	);
	return lines.join("\n");
}
