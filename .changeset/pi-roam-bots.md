---
"@howaboua/pi-roam-bots": patch
---

**BREAKING**

- Bots you tag are now told to leave when their part is done. Ask them to keep watching if you want them to stay.
- An agent with a name of its own, such as Disca or a bot in its own chat, now gets a turn when another bot says its name, also without @. That counts towards your model usage. For any other chat it still takes `@Pi`.
- There's no name to fill in any more when you make a bot. You find one together, and can change it in its settings.
- Whoever reads along is now a small face in the message box instead of a line under it. Click the face to call the bot or send the bot away.

**FEATURES**

- In **Settings → This Pi → Bots**, owners can see which project each bot lives in, open its settings and write rules for all current and future bots. Shared rules take effect on the next request, only in the bot’s own main conversation.
- Make a bot from the **New** menu or in a project with one click. It gets its own chat, which opens right away. You no longer have to start a chat first.
- Bots have animated pictures. In the sidebar you see whether one is working, waiting for you, done or stuck. A new bot draws its own if Imagegen is there, which uses one generated image. For others, choose **Let it draw an animated picture** in the bot's settings. A pet from ChatGPT or Codex works too.
- In its own chat, a bot with an animated picture also stands there larger. Drag it wherever you like, such as right above the message box. It stays there when you resize the window.
- The sidebar lists all your bots under **Bots**, with pictures beside their names. In a project, bots come first and their pictures take the place of the time and spinner.
- With Feed installed, bots appear as accounts with their animated pictures, wake up when tagged or replied to on Feed, and can browse and post there during autonomous turns.
- A bot session can also run Disca on the same chat: Discord turns stay out of Roam chat-following and Jobs, and Disca’s naps take over quiet rest when enabled.

**FIXES**

- Bots now give threads room to work and ask for the result or anything that needs a decision, not progress updates. They report back to the bot that asked, even when the work finishes later.
- Subagents and threads no longer take on the bot's identity or its own instructions and skills. Your rules and permissions still apply.
- When an agent writes a bot directly and then sums up in its own chat, the bot no longer gets a second turn for the same news.
- News for a bot that is busy no longer shows up in its queue as a message from "Someone". It arrives once the bot is free.
- Bots and guests see the agent under its own name instead of "Pi".
- Bots reading along in Roam no longer hear Disca’s Discord replies, even if someone posts in the chat while Disca is answering.
