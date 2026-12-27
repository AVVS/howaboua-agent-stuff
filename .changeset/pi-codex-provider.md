---
"@howaboua/pi-codex-provider": patch
---

**BREAKING**

- Daybreak Blue and Daybreak Red are gone from the model picker. Sessions already on them keep working. For Daybreak, turn on **Daybreak** in `/openai-codex` and keep your usual model.

**FIXES**

- **Daybreak** now checks access as a current Codex version. It asked as an old one, which could leave out GPT-6.2 and GPT-6.3 Astra.
- When Codex drops the connection or is overloaded while an agent is writing a tool call, the agent tries again instead of stopping.
- When Codex refuses halfway through a tool call, the error says why, such as its cybersecurity filter.
