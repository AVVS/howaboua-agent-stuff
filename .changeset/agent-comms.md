---
"@howaboua/agent-comms": minor
---

**FEATURES**

- Add Hub worker HTTP endpoints, authenticated SSE invalidations (`/api/hub/events`), the `task_complete` MCP tool, and the `agent-comms task complete` CLI command.
- Update `agent-comms hook <claude|antigravity>` to bind workers, claim directed inbox items, and run non-consuming Stop peeks.
