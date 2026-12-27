import type { Agent } from "@earendil-works/pi-roam/v1/worker";

type Native = Agent["callable"][number];

// Project only the cell contract. Roam keeps its own declarations for native calls.
function without(tool: Native, ...ignored: string[]) {
	const parameters: { properties?: Record<string, unknown> } = tool.parameters;
	const properties = { ...parameters.properties };
	for (const key of ignored) delete properties[key];
	return { ...parameters, properties };
}

export function agentGuidance(tool: Native): Native {
	if (tool.name === "pi__agent_to_agent__messages__send")
		return {
			...tool,
			description:
				"Steers another session’s main agent even with steer:false; one way, no report. Returns { as }: message (one reply allowed) or reply (send back to a session that wrote to you).",
			parameters: without(tool, "steer"),
		};
	if (!tool.name.startsWith("pi__subagents__tools__")) return tool;
	const subagent = tool.namespace
		? {
				...tool,
				namespace: {
					...tool.namespace,
					description: "Subagents for work that clearly splits or when asked.",
					instructions:
						"End your turn for automatic reports; never poll answer or list.",
				},
			}
		: tool;
	switch (tool.name) {
		case "pi__subagents__tools__spawn":
			return {
				...subagent,
				description:
					"Starts a reusable subagent asynchronously; wait/once ignored. Returns { name, conversation, tools, note? }. Same folder unless location set; parallel edits can collide.",
				parameters: without(tool, "wait", "once", "schema"),
			};
		case "pi__subagents__tools__send":
			return {
				...subagent,
				description:
					"Steers a subagent or main at its next step; wait ignored. Only main can message an archived subagent, restoring it.",
				parameters: without(tool, "wait"),
			};
		default:
			return subagent;
	}
}
