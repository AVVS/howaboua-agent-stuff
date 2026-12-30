---
"@howaboua/pi-roam-better-skills-tool": patch
---

**FEATURES**

- Name a document `Skill: Pocket Notes` in a chat and the agent can read it as a skill. If a file has the same name, choose `read roam:pocket-notes` or `read file:pocket-notes`.

- Name a document in this chat `Skill: Pocket Notes` and give the agent read access. It can read the skill directly in Roam. If a file has the same name, choose `read roam:pocket-notes` or `read file:pocket-notes`.
- Better Skills now honours Pi Roam’s native **Skills** (`user` and `project`) switches, lists skills offered by connected MCP servers (while keeping MCP’s approval prompt on load) and exposes passive `status` inspection.

**CHANGES**

- Checking for new skills each turn takes fewer calls to the conversation’s machine.
- Moved the folder layout and migration guide out of Settings into Roam’s built-in docs.

**FIXES**

- One malformed `SKILL.md` no longer prevents the agent from listing and reading other skills.
- The agent can find and read standalone Markdown skills directly inside a skills folder, just as it can in the terminal.
