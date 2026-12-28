# Decide what your agent can run

Use Guardian to make the agent wait for approval before running a command. If you're trying an unfamiliar program, Pi Sandbox gives it a separate virtual machine without your files. You can use both.

## Make Roam ask before running commands

In [Roam](roam.html), open **Plugins**, choose **Add plugin** and enter `npm:@howaboua/pi-roam-guardian`. [Guardian](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/roam/plugins/guardian/docs) starts with no rules. Installing it alone won't stop anything.

1. Open **Guardian** in Settings for the project you want to protect. Choose **Add a rule**.
2. Set **Applies to** to **Shell commands**. Leave **Only when it matches** empty to catch every command.
3. Under **Then**, choose **Ask me** and save.

Try a harmless request:

> Run a single shell command that prints the words "permission check". If it's denied, stop.

Look for **Run this command?** in the conversation or Inbox. Read the whole command. Choose **Don't run it** to test the rule. The agent should report that nothing ran. Ask again and choose **Run it** to see the output.

![The development version shows Deny and Allow once. Guardian 0.1.0 on npm has no Allow for session or Save as rule.](images/panel-guardian.webp)

In a shared space, **any participant can answer**. Each answer applies to one call. Only editors can change the rules. A project rule can't override a block inherited from above.

## Limit a tool

To block an entire tool, add a rule, choose **A tool** under **Applies to** and copy its name from **Steps** into **Tool name**. Leave **Only when it matches** empty, choose **Block it** and save. The development version also lets you pick individual actions such as **Browser: upload files**. Guardian 0.1.0 on npm doesn't offer that choice.

**Let a model check it** sends the call and recent messages to the checking model. By default that's the conversation's model. It can approve the call without asking you, so keep **Ask me** for decisions you want to make yourself.

## Set up Guardian in terminal Pi

The [terminal](terminal.html) uses its own rules. Install [Pi Codex Guardian](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/pi/extensions/codex-guardian) and start a fresh Pi session:

```sh
pi install npm:@howaboua/pi-codex-guardian
```

For one trusted project, create `.pi/pi-codex-guardian.json` in the project folder. For every project, use `~/.pi/agent/pi-codex-guardian.json`. If the file already exists, add the rule to its list rather than replacing it.

```json
{
  "rules": [
    { "action": "ask" }
  ]
}
```

With no tool or pattern specified, that rule covers the agent's shell commands. In Pi, reload and check that Guardian is on and shows the expected rule count:

```text
/guardian reload
/guardian status
```

Try the same harmless prompt. If nobody can answer in the terminal, Guardian blocks the call. If the file is invalid, it holds back calls until you fix the file and reload.

## Try a program away from your files

Guardian checks what the agent asks to run. It doesn't control what an approved program does next. For example, a rule that looks for a delete command won't catch a script that deletes files internally.

[Pi Sandbox](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/pi/extensions/sandbox) is a terminal extension. It needs Node.js 24 or newer, QEMU with `qemu-img`, KVM on Linux or HVF on macOS, and a Gondolin guest image with Python 3. The image isn't included.

```sh
pi install npm:@howaboua/pi-sandbox
```

Once you have the image, create `sandbox.yaml` in the project. Replace `guest-assets` with the path to its assets directory. Start Pi in that folder.

```yaml
version: 1
image: guest-assets
```

> Create a sandbox named trial from sandbox.yaml. Inside trial, write "hello" to /workspace/test.txt and read it back. Then stop the machine. Start it again and check that the file survived.

The guest starts without your project files, logins or internet access. The agent still has its ordinary tools outside the guest. Specify **inside trial** for each experiment. If the machine won't start, ask for its logs before trying again. Closing Pi leaves it running. Ask the agent to stop it to keep the disk or destroy it to delete the disk permanently.
