---
"@howaboua/pi-codex-conversion": patch
---

**FIXES**

- Steering during `exec` or `wait` lets the agent see your message sooner. The cell and any shell command keep running, and their output stays available.
