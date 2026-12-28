---
"@howaboua/pi-codex-conversion": patch
---

**FIXES**

- The agent can save larger results with `store()`. A single result can now use all the space left in the store.
- If another chat fills the notebook before your save finishes, the whole save rolls back. Later cells no longer retry it or copy session-only values into the project.
- Values deleted in another chat no longer reappear when the notebook reloads.
- When you steer during `exec` or `wait`, the agent can see your message sooner. The cell and any shell command keep running, and their output stays available. Thanks @isty2e.
