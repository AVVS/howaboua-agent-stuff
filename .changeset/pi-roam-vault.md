---
"@howaboua/pi-roam-vault": minor
---

**First release.** A lean, Roam-native visual knowledge vault and constellation graph over your existing Roam workspaces and documents, powered by a Blood-compiled Markdown Oxide engine (`529 KB` `oxide/oxide.wasm`) with zero separate database.

- Opens as a full multi-space Vault from the Coding sidebar and Home, automatically listing every readable workspace (Global, Projects, Bots, Sessions) and Roam Document in a Place-grouped Explorer with a Place-clustered force-directed graph, labeled territory halos, hover Place badges, non-overlapping neighbor labels, tag explorer, daily notes, quick switcher (`Ctrl/Cmd+K`), and refresh button.
- Focuses on the current place plus connected cross-space notes inside project tabs and the session or bot side pane, with a live mini graph, wikilink-aware reader, and one-click jump into Roam or the full Vault.
- Renders notes directly with Roam's native collaborative Document view (keeping built-in Comment, Edit, and Done controls intact) layered with a non-destructive `[[wikilink]]` highlight overlay, broken-link diagnostics, backlinks, unlinked mentions with one-click linking, and YAML frontmatter properties (`pinned: true`).
- Exposes graph-focused agent tools (`list`, `search`, `graph`, `diagnose`, `unlinked_mentions`, `link_mention`, `complete`, `embed`, `daily`) with `read` and `write` switches and `space` filters for `"self"` (strictly the caller's project + threads), `"session"`, `"here"`, `"global"`, `"all"`, or any Place/project/bot name; normal CRUD and `@` mentions stay in Roam's native document plugins.
- Uses Roam's semantic Elanor theme tokens everywhere, including dynamically resolved colors on the HTML5 graph canvas.
