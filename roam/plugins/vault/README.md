# Vault

An Obsidian-style visual knowledge vault inside Pi Roam, backed by a Roam-native Markdown Oxide engine written in Blood (`oxide/`). Organize notes with folders, frontmatter properties, `[[wikilinks]]`, `#Heading` & `^block-id` references, live `![[embeds]]`, backlinks, unlinked mentions, diagnostics, tags, natural-language daily notes, spatial canvases and an interactive constellation graph.

```sh
pi-roam plugin install npm:@howaboua/pi-roam-vault
```

## Views

- **Sidebar & Home:** Open **Vault** for the overarching view across Global and every project or session you can access.
- **Projects:** Each project gets a **Vault** tab focused on its own notes plus any cross-space notes connected to them.
- **Sessions & Bots:** Open the **Vault** side pane beside any chat to see that slice's mini graph and connected notes, or expand into the full Vault.
- **Chat `@` mentions:** Type `@` in any chat to attach a Vault note directly into the conversation.

## Features

- **Graph view:** Force-directed constellation colored by space, frontmatter `type` or `#tag`, with hub glow, unresolved ghost `[[links]]`, spotlight search and physics controls.
- **Notes & Blood Oxide engine:** Read, Split and Edit modes with smart `[[` completions (notes, `#Headings`, `^block-ids`, and natural daily dates like `[[tomorrow]]` or `[[next friday]]`), live `![[embed]]` transclusion, inline properties editor, local graph, backlinks, unlinked mentions with one-click linking, broken-link diagnostics and heading outline.
- **Daily notes:** One click (or natural-date agent call like `"today"`, `"tomorrow"`, `"next friday"`, `"in 3 days"`) opens or creates the matching note in your configured daily folder.
- **Spatial canvases:** Pin live note cards, sticky notes and group frames on an infinite board with curved connectors, or seed a canvas directly from your graph.
- **Import & Export:** Import `.md` files or whole Markdown folders into any space, and export spaces or the full Vault as JSON.

## Settings

In **Vault** settings, choose which agent actions are enabled (`read`, `write`, `delete`, `canvas`), the default write space (`Current place` or `Global`) and the daily notes folder (`daily` by default).
