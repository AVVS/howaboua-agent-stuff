---
"@howaboua/pi-roam-vault": patch
---

**First release.** An Obsidian-style visual knowledge vault inside Pi Roam powered by a Roam-native Markdown Oxide engine written in Blood and compiled to WebAssembly (`oxide/`).

- Opens as a full multi-space Vault from the Coding sidebar and Home, with an interactive force-directed graph, folder tree, tag explorer, daily notes, quick switcher (`Ctrl/Cmd+K`) and Markdown import/export.
- Focuses on the current place plus connected cross-space notes inside project tabs and the session/bot side pane, with a live mini graph and one-click jump to the full Vault.
- Adds Blood-powered Markdown Oxide features natively across UI and agent tools: `#Heading` and `^block-id` references, live `![[embed]]` transclusion cards, broken-link/heading/block diagnostics, unlinked mentions with one-click linking, smart `[[` completions and natural-language daily notes (`today`, `tomorrow`, `next friday`, `in 3 days`).
- Supports `@`-mentioning Vault notes in chats, YAML frontmatter properties, spatial canvases with note cards and curved connectors, and per-place Vault settings.
