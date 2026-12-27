---
"@howaboua/pi-codex-conversion": patch
---

**FIXES**

- The agent can save larger results with `store()`. A single result can now use all the space left in the store.
- When you steer during `exec` or `wait`, the agent can see your message sooner. The cell and any shell command keep running, and their output stays available.
