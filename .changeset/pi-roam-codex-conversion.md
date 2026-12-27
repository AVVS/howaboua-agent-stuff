---
"@howaboua/pi-roam-codex-conversion": patch
---

**BREAKING**

- Persistent moved out of the thinking level menu. Use the infinity button next to the model picker to turn it on or off without changing your thinking level.

**FEATURES**

- Another agent can send `/persistent <task>` to use Persistent for one turn, even in a reply. Your chat's Persistent setting stays as you left it.

**FIXES**

- PCC no longer asks bots to rename their home chat after the first task.
- Steering during `exec` or `wait` lets the agent see your message sooner. Running commands keep their session IDs and output. Follow-ups still wait for the turn to end.
- PCC now tells agents that messages to subagents steer their next step. Waiting for a reply doesn’t speed up delivery.
