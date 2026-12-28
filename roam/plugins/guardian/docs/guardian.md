# Guardian

Guardian enforces human-configured rules on tool calls and shell commands (`block`, `ask`, or `review` by a checking model).

## Cumulative rules

`Guardian` (`howaboua.guardian.rules`) stacks down the workspace tree. Adding a Guardian rule set in a project or session adds to the rules inherited from above; a lower rule set can tighten checks, never remove or weaken an inherited lock.

Each rule matches either:
- **Shell commands** (`tool: ""`) across shell execution tools, or
- **A named tool** (`tool` supports `*` wildcards such as `mcp__linear__*`),

filtered by an optional regular expression (`pattern`, or `""` for every call).

## Inspecting effective rules

Use `howaboua__guardian__rules__status` (read-only) to inspect the effective stacked rules and checking model in the current session:

- `active`: whether any rules are currently active.
- `ruleCount`: total number of stacked rules in effect.
- `rules`: effective `{ tool, pattern, action }` entries.
- `reviewer`: configured `{ provider, model }` checking model, or `null` for the conversation's own model.

Agents cannot modify, disable, or bypass Guardian rules.

## Requesting new rules

Only people with Editor access can create or edit `howaboua.guardian.rules`. When a new rule layer would help, an agent can propose one for human review via Roam's native Make request:

```ts
pi__things__workspace__request({
  kind: "howaboua.guardian.rules",
  prefill: {
    name: "Guardian",
    input: {
      rules: [{ tool: "", pattern: "git push|rm -rf", action: "ask" }],
    },
  },
});
```

## Approvals and sharing

When a rule triggers `ask` (or a `review` check defers to a person), Guardian raises a native Inbox approval request. Any participant in the shared place where the session runs can approve or deny that prompt.
