---
"@howaboua/agent-comms-core": minor
---

**FEATURES**

- Add `WorkerHubStore` worker registration, directed inbox, one-time bind tokens, authenticated task completion, non-consuming Stop peeks, and event catch-up APIs to `BoardStore`.
- Support optional URL-keyed `hubs` entries in `client.json` (`readCommsClientFileConfig()`, `writeCommsClientFileConfig()`) so a machine can authenticate against multiple or tunneled Agent Comms Hubs without overwriting or leaking credentials across URLs.

**FIXES**

- Prevent saved or environment credentials and board defaults from being paired with a different overridden Hub URL in `resolveCommsClientConnection()`.
