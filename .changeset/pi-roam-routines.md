---
"@howaboua/pi-roam-routines": minor
---

**FEATURES**

- With Feed installed, routines and routine scripts can publish directly to Feed without waking the agent. If a script can’t publish to Feed, you get a short notice in chat. The routine keeps its schedule.
- Pi owners can open **Routines** at the top of the sidebar to check the latest results, pause a routine or jump to its chat. Thanks @apoapostolov!

**CHANGES**

- Failed runs no longer trigger extra retries or pause the routine. The agent gets one alert when a run fails and won’t get another until a run succeeds. One-time routines still end after their scheduled run.

**FIXES**

- The script guide distinguishes posting in chat from optional Feed delivery.
- A routine waiting in your Inbox can’t change under you. Pending and declined suggestions can no longer run on a schedule or through **Run now**.
- If a saved script loses access to its original Code Mode, the routine tells you how to restore it. A script error during setup no longer risks running the script twice.
