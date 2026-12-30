---
"@howaboua/pi-roam-better-skills-tool": patch
---

**FEATURES**

- Name a document `Skill: Pocket Notes` in a chat, a project or **This Pi** and give the agent read access. Add supporting documents beside it for the agent to read on demand. It can read several skills together, including documents and files with the same name: `read roam:pocket-notes file:pocket-notes`.
- Better Skills now honours Pi Roam’s native **Skills** (`user` and `project`) switches, lists skills offered by connected MCP servers (while keeping MCP’s approval prompt on load) and exposes passive `status` inspection.

**CHANGES**

- Checking for new skills each turn takes fewer calls to the conversation’s machine.
- Moved the folder layout and migration guide out of Settings into Roam’s built-in docs.

**FIXES**

- One malformed `SKILL.md` no longer prevents the agent from listing and reading other skills.
- The agent can find and read standalone Markdown skills directly inside a skills folder, just as it can in the terminal.
