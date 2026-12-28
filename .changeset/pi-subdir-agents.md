---
"@howaboua/pi-subdir-agents": patch
---

**FIXES**

- Agents get nested `AGENTS.md` instructions again when a command also contains a variable, a wildcard, a redirect or a loop. Since the last update, one of those made it skip every folder in the command.
- Searches that list filenames or keep them with `head`, `sort` or `cut -d: -f1` bring in the instructions of the folders they found. Matching text alone no longer counts as a filename.
