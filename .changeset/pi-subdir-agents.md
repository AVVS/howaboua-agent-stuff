---
"@howaboua/pi-subdir-agents": patch
---

**FIXES**

- Agents get nested `AGENTS.md` instructions again when a command also contains a variable, a wildcard, a redirect or a loop. Since the last update, one of those made it skip every folder in the command.
- Searches shortened with `head`, `sort` or `cut`, and searches that only list file names, bring in the instructions of the folders they found.
