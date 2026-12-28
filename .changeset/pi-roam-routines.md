---
"@howaboua/pi-roam-routines": minor
---

**FEATURES**

- With Feed installed, routines and routine scripts can publish directly to Feed without waking the agent. If a script requests a Feed post and publishing fails, the routine retries that post before saving memory or marking the run complete. Optional copies of chat posts don’t block the routine.
- Pi owners can open **Routines** at the top of the sidebar to check the latest results, pause a routine or jump to its chat. Thanks @apoapostolov!

**FIXES**

- The script guide distinguishes posting in chat from optional Feed delivery.
- A routine waiting in your Inbox can’t change under you. Pending and declined suggestions can no longer run on a schedule or through **Run now**.
- If a saved script loses access to its original Code Mode, the routine tells you how to restore it. A script error during setup no longer risks running the script twice.
