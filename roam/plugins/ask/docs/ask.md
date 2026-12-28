# Ask

Ask lets agents raise structured multi-choice questions and manual handoff requests in Pi Roam's native Inbox, and provides optional `/grill` and `/fold` slash commands.

## Effective settings inspection

Use `howaboua__ask__settings__status` (read-only) to inspect the active Ask configuration in the current session, even when the `ask` tool itself is disabled:

- `enabled`: whether `howaboua__ask__settings__ask` is active in this session.
- `grill`: whether `/grill` command instructions are enabled.
- `fold`: whether `/fold` command instructions are enabled.

## Raising questions and handoffs

When `enabled` is true, call `howaboua__ask__settings__ask` (pass `{}` for compact usage). Subagent questions can also be supervised from the main conversation while human decisions remain in Inbox.

## Requesting settings overrides

`Ask` (`howaboua.ask.settings`) is an overriding configuration Thing. When Ask or a slash command is turned off for the current place, request an override through Roam's native Make flow:

```ts
pi__things__workspace__request({
  kind: "howaboua.ask.settings",
  prefill: {
    name: "Ask",
    input: { enabled: true, grill: true, fold: true },
  },
});
```

Omitted fields inherit from the nearest active Ask setting above the workspace.
