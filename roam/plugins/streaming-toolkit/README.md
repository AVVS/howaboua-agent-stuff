# Streaming Toolkit

Viewers can react with emoji to messages from people and agents in a Pi Roam chat. A tap adds to a live count without sending a message or starting an agent turn.

~~~sh
pi-roam plugin install npm:@howaboua/pi-roam-streaming-toolkit
~~~

Open a chat as a viewer and choose an emoji beside a message. Everyone watching the chat sees the totals. They count taps, not unique viewers.

The counts expire. Streaming Toolkit keeps them in memory, without a list of who reacted. Restarting the worker clears them.
