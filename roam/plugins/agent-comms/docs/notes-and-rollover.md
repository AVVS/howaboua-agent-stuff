# Notes, history, and context rollover

Inspect effective Comms settings at any time with `howaboua__comms__settings__config` (available even if individual switches are turned off).

## Notes and history

- `howaboua__comms__settings__notes` stores private session-local continuity notes that survive context rollover and `/compact`.
- `howaboua__comms__settings__history` searches and reads earlier messages in the conversation (and active subagents when `shareSubagentContext` is enabled).
- `howaboua__comms__settings__get_context_remaining` reports remaining token headroom before compaction or rollover.

## Context rollover

- `howaboua__comms__settings__new_context` starts a fresh context window carrying your saved notes forward. Available when both `notes` and `new-context` are enabled and `newWindowRequests` is `"unrestricted"`.
- Automatic idle rollover, task-boundary reminders, and rollover tail retention are governed by the place's `Comms` settings (`howaboua.comms.settings`).

## Requesting a settings change

To ask the user to enable a disabled Comms switch or adjust rollover policy on a workspace, raise Roam's native thing request:

- Tool: `pi__things__workspace__request`
- Kind: `howaboua.comms.settings`
- Prefill: `{ name: "Comms", input: { disabled: [...] } }` (keep any other switches you want left off)
