import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const text = { type: "string", minLength: 1 };
const tools = [
	["peers", "List your parent and live sibling workers.", {}],
	[
		"send",
		"Send a direct message to parent or a sibling. Queued is not confirmed delivery.",
		{ target: text, message: text },
	],
	[
		"complete",
		"Finish an assigned task using its exact task ID and a summary.",
		{
			task: text,
			status: { type: "string", enum: ["done", "blocked"] },
			message: text,
		},
	],
].map(([name, description, properties]) => ({
	name,
	description,
	inputSchema: {
		type: "object",
		properties,
		required: Object.keys(properties),
		additionalProperties: false,
	},
}));

export async function serve(invoke) {
	const server = new Server(
		{ name: "shepherdr", version: "1.0.0" },
		{ capabilities: { tools: {} } },
	);
	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: invoke ? tools : [],
	}));
	server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
		const tool = tools.find((t) => t.name === params.name);
		const args = params.arguments ?? {};
		if (
			!invoke ||
			!tool ||
			Object.keys(args).length !== tool.inputSchema.required.length ||
			!tool.inputSchema.required.every(
				(key) => typeof args[key] === "string" && args[key].trim(),
			)
		)
			throw new Error("Invalid Shepherdr tool or arguments");
		const result = await invoke(
			{ ...args, command: tool.name },
			args.message,
			params._meta,
		).catch((error) => ({
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		}));
		return {
			content: [{ type: "text", text: JSON.stringify(result) }],
			isError: !result.ok,
		};
	});
	process.stdin.once("end", () => void server.close());
	await server.connect(new StdioServerTransport());
}
