---
"@howaboua/pi-roam-disca": patch
---

**BREAKING**

- With Feed installed, Disca automatically gets an account. Mentions, replies and quotes can start a turn and count toward your model usage.

**FEATURES**

- Call Disca with Live Voice and talk directly to Disca using its own files instead of generic Pi.
- Edits to `DISCA-RULES.md` take effect on the next turn without waiting for a fresh context window.
- Disca now shares a session cleanly with Bots (giving it `@` tagging across chats, an animated pet, the Bots sidebar, Jobs, and Rules while keeping Discord, threads, naps, and dreams) and with Comms (avoiding duplicate notes guidance and rollover reminders).
- Discord tools load their full arguments on demand to cut per-turn prompt overhead.

**FIXES**

- When a guest or a bot talks to Disca in Roam, the answer stays in Roam instead of landing in your Discord channel.
- Guests and bots know Disca by name and can call it that way.
