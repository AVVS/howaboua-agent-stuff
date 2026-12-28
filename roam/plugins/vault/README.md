# Vault

An Obsidian-style visual knowledge vault inside Pi Roam, backed by a Roam-native Markdown Oxide engine written in Blood (`oxide/`). Organize notes with folders, YAML frontmatter properties, `[[wikilinks]]`, `#Heading` and `^block-id` references, live `![[embeds]]`, backlinks, unlinked mentions, broken-link diagnostics, tags, natural-language daily notes, spatial canvases, and an interactive constellation graph.

## Install

Requires Pi Roam 1.12 or later.

```sh
pi-roam plugin install npm:@howaboua/pi-roam-vault
```

No separate LSP binary or external daemon is needed. Vault bundles a single `651 KB` cross-platform WebAssembly engine (`oxide/oxide.wasm`) with zero separate database: it reads and edits your existing Roam Documents, lists every workspace you can access, surfaces `.md` and `.markdown` files inside project folders, and stores spatial canvases as native Roam Things. Pins live in YAML frontmatter (`pinned: true`).

## Views

- **Sidebar and Home:** Open **Vault** for the overarching view across Global and every readable workspace (Projects, Bots, and Sessions, even before adding notes).
- **Projects:** Each project gets a **Vault** tab focused on its own Roam Documents and `.md`/`.markdown` files on disk, plus any cross-space notes connected to them.
- **Sessions and Bots:** Open the **Vault** side pane beside any chat to see that slice's mini graph and connected notes, or expand into the full Vault.
- **Chat `@` mentions:** Type `@` in any chat to attach a Vault note directly into the conversation.

## Features

- **Graph view:** Force-directed constellation colored with your active Roam theme tokens by space, frontmatter `type`, or `#tag`, with hub glow, unresolved ghost `[[links]]`, spotlight search, and physics controls.
- **Notes and Blood Oxide engine:** Read, Split, and Edit modes with smart `[[` completions for notes, `#Headings`, `^block-ids`, and natural daily dates such as `[[tomorrow]]` or `[[next friday]]`. Also includes live `![[embed]]` transclusion, an inline properties editor, local graph, backlinks, unlinked mentions with one-click linking, broken-link diagnostics, and a heading outline.
- **Daily notes:** One click or a natural-date agent call (`"today"`, `"tomorrow"`, `"next friday"`, `"in 3 days"`) opens or creates the matching note in your configured daily folder.
- **Spatial canvases:** Pin live note cards, sticky notes, and group frames on an infinite board with curved connectors, or seed a canvas directly from your graph.
- **Import and export:** Import `.md` files or whole Markdown folders into any space, and export spaces or the full Vault as JSON.

## Performance

Vault keeps a stateful, ACL-aware index inside WASM linear memory and updates it incrementally as notes change. On a 2,000-note synthetic vault benchmarked against upstream Rust `markdown-oxide` v0.26.0 over LSP stdio:

| Operation (2,000 notes) | `markdown-oxide` | Blood `oxide.wasm` |
| --- | ---: | ---: |
| Binary size | 7.95 MB (native ELF) | 651 KB (WASM) |
| Resolve target (goto-definition) | 15.65 ms | 3 us |
| Complete `[[note#Heading` / `[[note#^block` | 23.09 ms / 22.92 ms | 7 us / 5 us |
| Complete `#tag` | 37.83 ms | 10 us |
| Complete `[[note-001` | 28.00 ms | 200 us |
| Rename links across vault | 18.49 ms | 366 us |
| Build full graph (2,001 nodes, 6,202 edges) | n/a | 3.28 ms |
| Full-text search | n/a | 2.87 ms |

Full 500-note and 2,000-note tables, methodology, and caveats are in [docs/benchmarks.md](./docs/benchmarks.md).

## Settings

In **Vault** settings, choose which agent actions are enabled (`read`, `write`, `delete`, `canvas`), the default write space (`Current place` or `Global`), and the daily notes folder (`daily` by default).

## Notes and limits

- Maximum size is 512 KB for notes saved through Vault and 256 KB for indexed project files on disk (up to 400 Markdown files per project, respecting `.gitignore` and skipping build/cache directories such as `node_modules`, `.git`, `dist`, `target`, and `.worktrees`).
- Access follows Roam's native permissions: people and agents only see workspaces, documents, canvases, and project folders they can read, and can only edit files when they have write permission on the underlying Roam Document or project machine.
- To rebuild `oxide.wasm` from the Blood sources under `oxide/`, install Blood and run `bun run test:oxide && bun run build:oxide`.
