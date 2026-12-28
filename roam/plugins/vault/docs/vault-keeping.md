# Vault Keeping

Keep what you will be glad to find again. A good note brings back what mattered, why it mattered, and how it connects to the rest of the graph.

## Structure

- Start durable notes with YAML frontmatter:

```markdown
---
type: concept
title: Human-readable title
description: One sentence explaining what this note lets people and agents know or do.
tags: [architecture, roam]
aliases: [Short Name]
---
```

- Reuse a consistent `type` vocabulary (`index`, `concept`, `person`, `project`, `decision`, `daily`, `curious`, `reference`).
- Keep one clear owner per subject; connect related notes with `[[wikilinks]]` or `[[folder/note|display text]]`.
- Maintain an `index.md` front door for each active space so both people and agents can traverse the map quickly.
- Put time-stamped sparks, logs, and session notes in daily notes (`vault({ action: "daily", append: "..." })`) and promote lasting understanding into dedicated concept notes.

## Spaces & Graph Hygiene

- **Global** (`space: "global"`) holds cross-project knowledge, shared people notes, and general references.
- **Place spaces** (`space: "here"`, the default) hold knowledge scoped to that project or bot session; cross-space `[[wikilinks]]` bridge spaces naturally and show up in both the full Vault graph and the place's connected slice.
- Use `vault({ action: "graph" })` periodically to spot orphan notes and unresolved `[[links]]` that deserve their own pages.
- Use Spatial Canvases (`canvas_save`) when arranging notes spatially clarifies dependencies, architecture, or active investigations.
