---
"@howaboua/pi-roam-better-skills-tool": patch
---

**BREAKING**

- Custom directories no longer bypass Roam’s **Skills** settings. If file skills disappear, make sure those settings are available to the chat and turn on **Home folder skills** or **Project skills** for the sources you want.

**FEATURES**

- Create, categorise and edit skills in **Your preferences → Better Skills**. Choose one chat, a project or **Global**.
- Agents can read several skills together, including documents and files with the same name: `read roam:pocket-notes file:pocket-notes`.
- Better Skills lists skills offered by connected MCP servers (while keeping MCP’s approval prompt on load) and exposes passive `status` inspection.

**CHANGES**

- Reading a skill automatically includes its accessible references. Agents can still read a single reference on its own.
- Checking for new skills each turn takes fewer calls to the conversation’s machine.
- Moved the folder layout and migration guide out of Settings into Roam’s built-in docs.

**FIXES**

- One malformed `SKILL.md` no longer prevents the agent from listing and reading other skills.
- The agent can find and read standalone Markdown skills directly inside a skills folder, just as it can in the terminal.
