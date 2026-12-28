---
"@howaboua/pi-roam-vault": minor
---

**First release.** A visual knowledge vault inside Pi Roam with zero separate database: it automatically indexes your existing Roam Documents, Workspaces, and project Markdown files on disk, stores spatial canvases as native Roam Things, follows your active Roam theme, and runs a Roam-native Markdown Oxide engine written in Blood and compiled to WebAssembly (`oxide/oxide.wasm`).

- Opens as a full multi-space Vault from the Coding sidebar and Home, showing every readable workspace (Global, Projects, Bots, Sessions) along with an interactive force-directed graph, folder tree, tag explorer, daily notes, quick switcher (`Ctrl/Cmd+K`), refresh control, and Markdown import and export.
- Focuses on the current place plus connected cross-space notes inside project tabs and the session or bot side pane, with a live mini graph and one-click jump to the full Vault. When creating a note in a project space, choose between a Roam Page or a project `.md` file.
- Runs a stateful, ACL-aware Blood Oxide index in WASM memory for `#Heading` and `^block-id` references, live `![[embed]]` transclusion cards, broken-link diagnostics, unlinked mentions with one-click linking, smart `[[` completions, vault-wide link rewrites, full-text search, and natural-language daily notes (`today`, `tomorrow`, `next friday`, `in 3 days`).
- Supports `@`-mentioning Vault notes in chats, YAML frontmatter properties (including `pinned: true`), spatial canvases stored as native Roam Things (`howaboua.vault.canvas`), and per-place Vault settings.
- Uses Roam's semantic Elanor theme tokens everywhere, including dynamically resolved colors on the HTML5 graph canvas.
