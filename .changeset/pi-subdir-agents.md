---
"@howaboua/pi-subdir-agents": patch
---

**FIXES**

- Agents get nested `AGENTS.md` instructions again when a command also contains a variable, a wildcard, a redirect or a loop. Since the last update, one of those made it skip every folder in the command.
