---
"@howaboua/pi-roam-subdir-agents": patch
---

**FIXES**

- Agents now get nested `AGENTS.md` instructions when a shell command keeps running in the background.
- They also get them when a command contains a variable, a wildcard, a redirect or a loop. One of those used to make it skip every folder in the command.
- When a search such as `rg` finds files in a folder, agents get that folder’s instructions right away. In PCC cells this needs the PCC update too.
- Nested subdirectories now also load `AGENTS.override.md`, `AGENTS.MD`, `CLAUDE.md` and `CLAUDE.MD` in the same precedence order as Pi Roam.
