---
"@howaboua/pi-roam-better-skills-tool": patch
---

**FEATURES**

- Write skills in Roam. **Skills** in the sidebar lists them all: make one, edit it, drag it to another category, or move it between Global, a project and a chat.
- Agents can write and improve skills, with files and scripts. Ask one to remember how something is done.
- See every version of a skill and who changed it, and restore any of them.
- Type `@` to hand a skill to an agent.
- The page also shows skills from your projects and home folder. Copy them into Roam, or copy a Roam skill into a repository.
- **Writing skills**, a skill you can change or delete, tells agents how to write a good one and where it belongs.
- Agents can read several skills together, including ones with the same name from Roam and from disk.
- Better Skills lists skills offered by connected MCP servers. MCP still asks before one loads.

**CHANGES**

- Skills made for Claude Code, Codex, Gemini, Cursor and OpenCode count too, in projects and in your home folder. `~/.agents/skills` is no longer left out.
- Roam’s own **Skills** settings now decide whether skills from projects and your home folder count, custom folders included.
- Folders you set yourself keep working. New installations have no folder settings.
- Checking for new skills each turn takes fewer calls to the conversation’s machine.

**FIXES**

- One malformed `SKILL.md` no longer prevents the agent from listing and reading other skills. The Skills page says what’s wrong with it.
- The agent can find and read standalone Markdown skills directly inside a skills folder, just as it can in the terminal.
