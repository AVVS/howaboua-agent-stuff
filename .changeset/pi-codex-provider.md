---
"@howaboua/pi-codex-provider": patch
---

**CHANGES**

- The **Daybreak** toggle in `/openai-codex` replaces Daybreak Blue and Daybreak Red in the model picker. Existing sessions on those models keep working.

**FIXES**

- With Suggestions on, Codex can send just your next message instead of resending the whole conversation. Thanks @Serali-Nerri.
- Persistent mode names the model it needs without directing you to a separate extension.
- **Daybreak** now checks access as a current Codex version. It asked as an old one, which could leave out GPT-6.2 and GPT-6.3 Astra.
- If Codex drops the connection or reports an overload while the agent prepares a tool call, Pi can try again. At the 60-minute connection limit, the error confirms that the interrupted call didn't run.
- When a delay exceeds Pi's automatic retry limit, you see how long Codex asked you to wait and when to try again.
- When Codex refuses halfway through a tool call, the error says why, such as its cybersecurity filter.
