---
"@howaboua/pi-roam-codex-conversion": patch
---

**BREAKING**

- PCC subagents now report back automatically. Spawn ignores `wait`, `once` and `schema`; send ignores `wait`. Message the same subagent by name to continue.
- PCC messages to another session now steer its agent at the next step, even with `steer: false`.
- Persistent moved out of the thinking level menu. Use the infinity button next to the model picker to turn it on or off without changing your thinking level.

**FEATURES**

- Another agent can send `/persistent <task>` to use Persistent for one turn, even in a reply. Your chat's Persistent setting stays as you left it.
- Other Roam plugins can read and switch Persistent mode when PCC offers it. Thanks @PurpleMyst.

**FIXES**

- Persistent waits for your saved choice before showing On or Off and checks the main conversation again before saving. Thanks @PurpleMyst.
- The agent can save larger results with `store()`. A single result can now use all the space left in the store.
- If another chat fills the notebook before your save finishes, the whole save rolls back. Later cells no longer retry it or copy session-only values into the project.
- Values deleted in another chat no longer reappear when the notebook reloads.
- PCC no longer asks bots to rename their home chat after the first task.
- Steering during `exec` or `wait` lets the agent see your message sooner. Running commands keep their session IDs and output. Follow-ups still wait for the turn to end. Thanks @isty2e.
- Turning off shell commands keeps Roam’s file reader available. If the agent lacks `apply_patch`, it keeps any Roam editing tools you gave it.
- Agents get the same push as in the terminal to carry on with the next step and check their findings, instead of stopping at a report. They’re also told not to redo work they gave to a subagent.
- Nested AGENTS.md can now see which folders a search in a cell found, so their instructions arrive with the results.
- The agent sees what deferred tools and groups do before choosing one. Looking up a tool also shows its instructions and what it returns.
- Cells now warn the agent when a tool returned only part of its text.
- If Roam lists an MCP server as connecting, a cell calling a tool by its full name waits up to a minute for it to appear.
