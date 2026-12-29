---
name: pi-stuff-roam-design
description: "Read before creating or changing a Pi Roam plugin, including its settings or schemas, or promoting Roam code to shared/."
---

Discover and load applicable general extension-design, codebase-hygiene and interface-craft skills before structural or UI work, and load an applicable tool-contracts skill before changing agent-facing prompts or tool schemas. Check the pinned `@earendil-works/pi-roam` types and `roam/plugins/AGENTS.md` before coding — never assume unreleased upstream APIs.

## Upgrade existing installations

Before changing a schema, trace every stored value, table, kind and remote that embeds it. Even making one field nullable can change all their contracts. Version each affected consumer separately. Use `migrate` for `thingValue`, `evolveTable` for tables and `Kind.evolve()` with `accepts` for kinds held open by Roam.

In an isolated Roam instance, save a non-default value with the previous live build. Apply the new build to the same store with a chat open. Verify registration, read and change the saved value, and use the affected capability from that chat. Check an unset default separately. A clean install, passing typecheck or successful Apply message cannot prove an upgrade works.

## Place work where it belongs in Roam

Start from the human and agent task inside Roam, not from a terminal extension's settings screen or filesystem layout. Choose the storage and UI surface by who owns it, who interacts with it, and how long it lasts:

- **Roam Page (`pi.markdown-documents`):** Use when people and/or agents read, edit, comment on, share, or collaborate on the content across desktop and phone (identity, working norms, curated knowledge). Never fall back to loose markdown files on disk when Roam Pages fit.
- **Private plugin state / local continuity files:** Use for internal plumbing and session continuity artifacts humans are not meant to browse or edit (compaction notes, SQLite caches, media downloads). Never turn internal state into user-facing Roam Pages or Things — avoid UI clutter.
- **Workspace Thing (`configuration: true` vs content):** Use configuration Things for place-inheritable settings and Vault-backed credentials (`pi.secrets`); use content Things (with views and `thingMention` / `MentionTypes`) for objects people return to or `@`-reference in chat.
- **Side pane (`SessionParts`):** Use for passive inspection or interaction beside a conversation. Opening a pane must never run a command, spawn a shell, or mutate the underlying object. Omit repeated headings when the tab or phone strip already names the pane.
- **Preferences vs `PiSettings`:** Put per-person defaults in Preferences and install-wide settings (shared ports, server-wide OAuth/admin config) in `PiSettings` (`this-pi`) — never bury a global setting inside individual Thing settings or require raw process env vars when Roam Vault + `PiSettings` can own it.

## Give agents control over their own setup

Flip setup from "user hunts through Settings" to "agent inspects and drives its working setup":

- **No blind agents:** Expose read-only inspection of effective non-secret config, readiness, and active locks whenever behaviour depends on settings. Do not make agents discover constraints only by crashing into errors.
- **Two-tier rules for autonomous or social agents:** Separate **Hard Rules** (human-only locks enforced by Roam permissions, place-inheritable cumulatively down Global → Project → Thing — never a writable file in the agent's folder) from **Working Rules / Operating Norms** (agent-editable Roam Page or structured field, human-commentable, strictly subordinate to Hard Rules).
- **Inbox-first for secrets, billing and human consent:** Give config kinds real `input` schemas and `make` forms so agents can raise Roam's native prefilled Make requests (`pi__things__workspace__request`), and use `requestForm` + `raiseAsAgents` for Vault-backed secrets, OAuth sign-ins, and approvals — never return prose telling the agent to send the user hunting in Settings. Keep human-in-the-loop waits in Inbox so they work on mobile and across chats, not buried in a side-pane badge.
- **Do not overcook tool toggling:** Place-level capability sets (`AgentTools`) gate whether a place has a capability; do not make cohesive core identity or behavioural tools individually toggleable off by the agent. Never render `ManageRow` unless `switchesTools` is actually wired in the worker.

## Blend into Roam inside; document cleanly for agents

- **Native host controls first:** Build panes and Settings with Pi Roam and Elanor controls (`TitleRow`, `RowList`, `CheckRow`, `PickRow`, `ValueRow`, `RowNote`, `SearchField`, `ConfirmPopover`/`ConfirmSheet`, `WorkingMark`, `EmptyState`, `NotAvailable`, `ErrorLine`, `TextEditor` + `useCollabText`) and semantic theme tokens. Handle all four hold states distinctly (`loading`, `empty`, `unavailable`, `failed`) — a refused or offline read must never look like a valid empty list.
- **Clean screens:** No taglines, eyebrows, helper prose, or migration tutorials inside working screens or Settings. Put agent-discoverable reference guides in `<plugin>/docs/<topic>.md` and include `"docs"` in `package.json` `"files"` so Roam's `pi.docs` serves them on demand.
- **Keyboard, focus and theme durability:** Icon buttons need translated accessible names and tooltips; Escape dismisses popups and restores focus; switching light/dark theme with focus in a field must preserve draft, selection, and focus.
- **Mandatory `ShareParts` disclosures:** Contribute to `ShareParts` (`share` and `invite` slots) whenever sharing a place or thing exposes external messaging/DMs, credentials/accounts, personal browser profiles, private context, or agent-waking power.

## Promote to `shared/` by the Rule of Two

Compose standalone plugins through Layer 1 registries and synced `shared/` modules — do not introduce a running core backbone plugin just to share types or registries.

- **Keep local until two plugins truly share the same invariant or contract:** Visual resemblance alone does not justify extraction. Wait until a second plugin genuinely needs the exact behaviour or cross-plugin contract.
- **Move all consumers together:** When promoting, place the module under `shared/<name>/`, register it in `scripts/shared-sources.mjs` (checking any per-plugin filename allowlists), run `bun run sync:shared`, and migrate every consumer in the same change. Never leave hand-copied duplicate registry tokens or half-migrated helpers behind.
- **Design registries for independent upgrades and composition:** Keep cross-plugin registries additive at the same version where possible; when multiple plugins can contribute to one actor or capability space, include deterministic priority and explicit `"unclaimed"` vs `"skipped"` semantics so one plugin never silently clobbers another or bypasses its policy switches.
- **Never hijack single-owner host chrome:** Avoid `{ replaces: true }` on global tokens like `Composer` or `AnswerFoot` with hardcoded checks for sibling plugin IDs; coordinate through composable registries or leave global chrome ownership out of standalone feature plugins.
