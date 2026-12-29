---
"@howaboua/pi-roam-live-voice": patch
---

**FEATURES**

- Admins can choose a provider for editors to dictate into Feed. Enable it separately for Global and each project. Dictation only adds text to the draft, even with **Send on finish** on.
- Turn on **Send on finish** in Live Voice to send just your transcript or recording and leave your draft untouched. It’s off by default.
- Calls in a chat with more than one resident persona (such as a Bot that also runs Disca) combine both personas instead of dropping one.
- Agents can inspect active non-secret Live Voice settings and provider readiness (`status`).
- Active voice calls now announce waiting Inbox requests from Guardian, Browser, Swarm, Bots, Disca, MCP and Roam itself, not only Ask.
- Voice recordings now work with any audio-capable model provider (including Gemini Interactions), not only Codex Astra.
