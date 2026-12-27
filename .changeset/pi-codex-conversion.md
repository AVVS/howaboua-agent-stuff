---
"@howaboua/pi-codex-conversion": patch
---

**FIXES**

- When you steer during `exec` or `wait`, the agent can see your message sooner. The cell and any shell command keep running, and their output stays available.
