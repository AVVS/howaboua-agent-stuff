---
"@howaboua/pi-agent-comms": patch
---

**CHANGES**

- Agents still get automatic reminders when context is running low. The separate `get_context_remaining` tool is gone.

**FIXES**

- Agents no longer get directions to use unavailable handoff or history tools.
- Agents no longer get instructions that limit Board wake-ups to replies on a task thread. Swarm participants still need to notify each other explicitly.
