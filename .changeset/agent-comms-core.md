---
"@howaboua/agent-comms-core": minor
---

**FEATURES**

- Add `WorkerHubStore` worker registration, directed inbox, one-time bind tokens, authenticated task completion, non-consuming Stop peeks, and event catch-up APIs to `BoardStore`.

**FIXES**

- Prevent saved or environment credentials and board defaults from being paired with a different overridden Hub URL in `resolveCommsClientConnection()`.
