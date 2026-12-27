---
"@howaboua/pi-roam-codex-provider": patch
---

**BREAKING**

- Persistent moved out of the thinking level menu. Use the infinity button next to the model picker to turn it on or off without changing your thinking level.
- Daybreak Blue and Daybreak Red are gone from your ChatGPT account’s models. Chats and defaults that use them need another model. For Daybreak, turn on **Daybreak** in the account’s settings and keep your usual model.

**FEATURES**

- Another agent can send `/persistent <task>` to use Persistent for one turn, even in a reply. Your chat's Persistent setting stays as you left it.
- Other Roam plugins can read and switch Persistent mode when the Codex provider offers it.
- Type `/fast` to turn Fast mode on or off for just the session you're in, including its subagents. A bolt by the model picker shows while it's on.
- Turn on **Latest models only** in your Codex account’s settings to hide older versions from the model picker and from agents starting subagents.
- Choose **Codex Fast mode** per model for a project or a single session. Your ChatGPT account’s settings still apply unless you override them. Thanks @PurpleMyst.

**FIXES**

- **Daybreak** now checks access as a current Codex version. It asked as an old one, which could leave out GPT-6.2 and GPT-6.3 Astra.
- Codex usage sits closer to the model picker and no longer makes the message box jump when you switch chats.
- Persistent waits for your saved choice before showing On or Off and checks the main conversation again before saving.
- When Codex drops the connection or is overloaded while an agent is writing a tool call, the agent tries again instead of stopping.
- When Codex refuses halfway through a tool call, the error says why, such as its cybersecurity filter.
