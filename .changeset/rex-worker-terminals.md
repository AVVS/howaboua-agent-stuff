---
"@howaboua/pi-shepherdr": minor
---

**FEATURES**

- Run Pi workers in Rex panes or tabs and discover, message, and supervise Pi sessions across Rex and local Herdr Core.
- Launch Antigravity and Claude Code workers on local Core, local Rex, or remote Rex through Agent Comms Hub (server mode or local SQLite fallback) with stock `agent-comms` hooks, idle composer wakes, explicit task completion, and Swarm TUI participation in both native and server Board modes.
- Map per-host remote Agent Comms Hub URLs via `remoteHubUrls` in `~/.pi/agent/pi-shepherdr.json` so remote Rex workers can reach a local Hub over SSH or FRP loopback tunnels.
- Address external workers by name, mute automatic Stop reports without losing `read latest`, and delegate tasks with optional `wait: true` settled by explicit completion or verified process exit.
- `/mode` supports external harness targets (`agy/<model>:<effort>`, `claude/<model>:<effort>`) and harness-scoped wildcards (`pi/*`, `agy/*`, `claude/*`) while keeping `main`, `all`, and `roles` Pi-only.
