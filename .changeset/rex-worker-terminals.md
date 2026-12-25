---
"@howaboua/pi-shepherdr": minor
---

Run Pi workers in Rex panes or tabs. Discover, message and supervise Pi sessions across Rex and the default local Herdr Core. Workers survive reloads and monitoring follows moved tabs.

From a saved Pi session, newly launched Antigravity and Claude Code workers can message their parent and discover and message live external siblings on the same branch without Board.

Address external workers by name and mute automatic turn reports without losing the latest reply. Delegate a task and optionally wait for explicit completion or a verified worker exit. Ordinary turn replies do not complete tasks.

Claude Code and Antigravity workers reuse MCP connections for direct coordination. Empty notice hooks skip Node startup. Run `node src/install-agy-plugin.mjs` from the Shepherdr package to enable Antigravity's conversation-bound MCP tools.

Launch Claude Code and Antigravity on local Core or Rex. Send direct updates through worker hooks and use Board for shared discussions. Stop hooks return the final reply even when the parent is idle. Install or update the Shepherdr plugin in Antigravity to enable these hooks. Rex workers no longer copy the controller's environment into saved settings. Configure authentication in each CLI.

`/mode` now supports external harness targets (`agy/<model>:<effort>`, `claude/<model>:<effort>`) and harness-scoped wildcards (`pi/*`, `agy/*`, `claude/*`) in `profiles` while keeping `main`, `all`, and `roles` Pi-only.
