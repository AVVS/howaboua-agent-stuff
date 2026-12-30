# Profile

Open **Profile** from Home or the app switcher. Choose a project in Profile to narrow the view. In Coding, you can also open a project’s **⋯ → Profile** menu on desktop or phone. Terminal Pi sessions don’t count.

## Install

On the computer running Pi Roam 1.12, download the [dev ZIP](https://github.com/IgorWarzocha/howaboua-agent-stuff/archive/refs/heads/dev.zip) and extract it somewhere permanent. With Roam running, open a terminal in the extracted folder and run:

```sh
pi-roam plugin install ./roam/plugins/profile
```

## What the numbers cover

Local history collection is off by default. Turn it on in **Pi Settings** and choose a refresh schedule. Collection runs for the owner who enables it.

Profile can count individually archived chats without waking them. If you archive a whole project, Roam lists the project but not the chats inside it, so those chats are missing from the scan. Profile can’t recover a chat deleted before collection.
