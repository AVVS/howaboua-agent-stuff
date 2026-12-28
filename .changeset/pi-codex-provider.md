---
"@howaboua/pi-codex-provider": patch
---

**CHANGES**

- The **Daybreak** toggle in `/openai-codex` replaces Daybreak Blue and Daybreak Red in the model picker. Existing sessions on those models keep working.

**FIXES**

- Persistent mode names the model it needs without directing you to a separate extension.
- **Daybreak** now checks access as a current Codex version. It asked as an old one, which could leave out GPT-6.2 and GPT-6.3 Astra.
- When Codex drops the connection or is overloaded while an agent is writing a tool call, the agent can retry the call.
- When Codex refuses halfway through a tool call, the error says why, such as its cybersecurity filter.
