---
"@howaboua/pi-roam-vault": minor
---

**First release.** An Obsidian-style visual knowledge vault inside Pi Roam powered by a Roam-native Markdown Oxide engine written in Blood and compiled to WebAssembly (`oxide/oxide.wasm`).

- Opens as a full multi-space Vault from the Coding sidebar and Home, with an interactive force-directed graph, folder tree, tag explorer, daily notes, quick switcher (`Ctrl/Cmd+K`), and Markdown import and export.
- Focuses on the current place plus connected cross-space notes inside project tabs and the session or bot side pane, with a live mini graph and one-click jump to the full Vault.
- Runs a stateful, ACL-aware Blood Oxide index in WASM memory for `#Heading` and `^block-id` references, live `![[embed]]` transclusion cards, broken-link diagnostics, unlinked mentions with one-click linking, smart `[[` completions, vault-wide link rewrites, full-text search, and natural-language daily notes (`today`, `tomorrow`, `next friday`, `in 3 days`).
- Supports `@`-mentioning Vault notes in chats, YAML frontmatter properties, spatial canvases with note cards and curved connectors, and per-place Vault settings.
