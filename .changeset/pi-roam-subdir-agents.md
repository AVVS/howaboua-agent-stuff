---
"@howaboua/pi-roam-subdir-agents": patch
---

**FIXES**

- Agents now get nested `AGENTS.md` instructions when a shell command keeps running in the background.
- They also get them when a command contains a variable, a wildcard, a redirect or a loop. One of those used to make it skip every folder in the command.
