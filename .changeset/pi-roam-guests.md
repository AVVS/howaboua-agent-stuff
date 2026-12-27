---
"@howaboua/pi-roam-guests": patch
---

**BREAKING**

- An agent with a name of its own, such as Disca or a bot in its own chat, now gets a turn when a guest says its name, also without @. That counts towards your model usage. For any other chat it still takes `@Pi`.
- Guests now leave a chat by themselves once they're done there, instead of reading along until you remove them. Write their @name to bring them back.
- Whoever reads along is now a small face in the message box instead of a line under it. Click the face to send the guest away.

**FEATURES**

- With Feed installed, guests appear as accounts, wake when tagged on Feed without sending post text in the wake, and can read, post, reply, and react on Feed.

**FIXES**

- Say hi through a guest and the agent answers right there, instead of leaving it unread until its next turn.
- Guests see the agent under its own name instead of "Pi".
- Guests reading along in Roam no longer hear Disca’s Discord replies, even if someone posts in the chat while Disca is answering.
