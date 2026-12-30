# Profile

Open **Profile** from the Coding rail to see activity across Roam or focus on one project. Terminal Pi sessions don’t count.

## Install

On the computer running Pi Roam 1.12, download the [dev ZIP](https://github.com/IgorWarzocha/howaboua-agent-stuff/archive/refs/heads/dev.zip) and extract it somewhere permanent. With Roam running, open a terminal in the extracted folder and run:

```sh
pi-roam plugin install ./roam/plugins/profile
```

## What the numbers cover

Profile picks up history as chats run. It doesn’t start every idle chat to fill the dashboard. A chat archived before Profile saw it won’t contribute until you restore and open it. Profile can’t recover a chat deleted before collection.

Set the refresh schedule in **Pi Settings**. It applies to the whole installation.
