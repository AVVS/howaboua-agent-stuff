import { setTimeout as delay } from "node:timers/promises";
import { object } from "./core/protocol.js";
import type { StartedAgent } from "./launch-contract.js";
import { type BackendConnection, isRexConnection } from "./rex/backend.js";
import { rexBlockCall, rexCapture } from "./rex/cli.js";

export function emptyAgyPrompt(screen: string) {
	return /(?:^|\n)> *(?:Auto mode: [^\n]*)?\n─+\n\? for shortcuts[^\n]*$/.test(
		screen,
	);
}

export async function prepareAgyPrompt(
	client: BackendConnection,
	started: StartedAgent,
	model: string,
	linked: boolean,
	signal: AbortSignal,
) {
	const terminal = started.id;
	const session = started.cleanup?.sessionId;
	const timeout = AbortSignal.timeout(90_000);
	const ready = AbortSignal.any([signal, timeout]);
	const read = async () => {
		if (isRexConnection(client)) {
			if (!session) throw new Error("Missing AGY Rex session");
			return rexCapture(session, terminal, { signal: ready });
		}
		const { text } = object(
			await client.core.request(
				"terminal.read",
				{ terminal, lines: 0 },
				{ signal: ready },
			),
		);
		if (typeof text !== "string") throw new Error("Missing AGY screen");
		return text;
	};
	async function input(text: string, key?: "enter" | "esc") {
		if (isRexConnection(client)) {
			if (!session) throw new Error("Missing AGY Rex session");
			const data =
				key === "enter"
					? "\r"
					: key === "esc"
						? "\x1b"
						: "\x1b[200~" + text + "\x1b[201~\r";
			await rexBlockCall(
				session,
				terminal,
				"write",
				{ data },
				{ signal: ready },
			);
			return;
		}
		if (key)
			await client.core.request(
				"terminal.keys",
				{ terminal, keys: [key] },
				{ signal: ready },
			);
		else
			await client.core.request(
				"terminal.send",
				{ terminal, text },
				{ signal: ready },
			);
	}
	async function waitFor(stage: string, matches: (screen: string) => boolean) {
		try {
			while (!matches((await read()).trimEnd()))
				await delay(300, undefined, { signal: ready });
		} catch (error) {
			if (timeout.aborted)
				throw new Error(
					"AGY did not reach " + stage + " within 90s. No task sent.",
					{ cause: error },
				);
			throw error;
		}
	}
	// AGY can display the requested model in the footer even when it ignored --model.
	const parts = model.split("-");
	const family = "gemini " + parts.at(-2);
	const effort = parts.at(-1);
	await waitFor("the empty prompt", emptyAgyPrompt);
	await input("/model");
	await waitFor("model selection for " + model, (screen) => {
		const menu = screen.slice(screen.lastIndexOf("Switch Model")).toLowerCase();
		return (
			menu.includes("switch model") &&
			menu.replace(/\s+/g, " ").includes("> " + family + " (current)") &&
			menu.endsWith(family + " · " + effort)
		);
	});
	await input("", "enter");
	await waitFor(
		"confirmation of " + model,
		(screen) =>
			emptyAgyPrompt(screen) &&
			screen
				.toLowerCase()
				.includes("model set to " + family + " (" + effort + ")"),
	);
	if (linked) {
		await input("/mcp");
		await waitFor("Agent Comms Board and Notes", (screen) => {
			const menu = screen.slice(screen.lastIndexOf("MCP Servers"));
			const tools = menu.match(
				/✓\s+agent-comms_agent_comms\s+Tools:\s*([\w, \n]+)/,
			)?.[1];
			return !!tools && /\bboard\b/.test(tools) && /\bnotes\b/.test(tools);
		});
		await input("", "esc");
		await waitFor("the empty prompt after MCP setup", emptyAgyPrompt);
	}
	return (prompt: string) => input(prompt);
}
