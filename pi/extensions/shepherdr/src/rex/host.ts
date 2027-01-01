import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { TerminalHost, TerminalMachine } from "../terminal-backend.js";
import {
	closeParentLifetimeBlocks,
	RexConnection,
	verifyLocalRexBlock,
} from "./backend.js";
import { publishRexBlockBinding } from "./binding.js";
import { isRexSelected, rexBlockId } from "./env.js";

const REX_REQUIRED =
	"Agent operations require a local Rex block (REX_BLOCK set without HC_TERMINAL_SOCKET) and Rex API revision 31+. Call agents with {} to list actions or { commands: true } to list this session's slash commands. /herdr settings remain available.";

/** Rex observes OSC 7501 status reports written by the program in its terminal. */
function registerRexStatus(pi: ExtensionAPI): void {
	if (!isRexSelected() || !process.stdout.isTTY) return;
	let active = false;
	let running = false;
	let failed = false;
	let blocked = 0;
	let last = "";
	const publish = (state: string) => {
		if (!active || state === last) return;
		last = state;
		process.stdout.write(`\x1b]7501;state=${state}:app=pi\x1b\\`);
	};
	const current = () =>
		publish(blocked ? "blocked" : running ? "working" : "idle");
	pi.events.on("herdr:blocked", (value: unknown) => {
		if (
			!active ||
			typeof value !== "object" ||
			value === null ||
			!("active" in value) ||
			typeof value.active !== "boolean"
		)
			return;
		blocked = value.active ? blocked + 1 : Math.max(0, blocked - 1);
		current();
	});
	pi.on("session_start", (_event, ctx) => {
		active = ctx.mode === "tui";
		blocked = 0;
		running = !ctx.isIdle();
		failed = false;
		last = "";
		current();
	});
	pi.on("before_agent_start", () => {
		running = true;
		failed = false;
		current();
	});
	pi.on("agent_start", () => {
		running = true;
		current();
	});
	pi.on("agent_end", (event) => {
		const reply = event.messages.findLast(
			(message) => message.role === "assistant",
		);
		failed = reply?.role === "assistant" && reply.stopReason === "error";
	});
	pi.on("agent_settled", (event) => {
		running = false;
		publish(
			blocked ? "blocked" : event.aborted ? "idle" : failed ? "error" : "done",
		);
	});
	pi.on("session_shutdown", () => {
		publish("clear");
		active = false;
	});
}

export const rexTerminalHost: TerminalHost = {
	kind: "rex",
	requiredMessage: REX_REQUIRED,
	isAvailable(): boolean {
		return isRexSelected();
	},
	tuiTerminalId(ctx: ExtensionContext): string | undefined {
		return ctx.mode === "tui" ? rexBlockId() : undefined;
	},
	promptGuidelines(): string[] {
		return this.isAvailable()
			? [
					"agents: Agents it does not list, other panes and terminal controls → rex --help (or rex skill).",
				]
			: [];
	},
	registerStatus(pi: ExtensionAPI): void {
		registerRexStatus(pi);
		pi.on("session_shutdown", async ({ reason }) => {
			if (reason === "quit") await closeParentLifetimeBlocks();
		});
	},
	async publishSession(
		ctx: ExtensionContext,
		sessionFile: string,
		worker: boolean,
	): Promise<(() => Promise<void>) | undefined> {
		const blockId = ctx.mode === "tui" ? rexBlockId() : undefined;
		if (!blockId) return undefined;
		const { hostId } = await verifyLocalRexBlock(blockId);
		return publishRexBlockBinding({
			blockId,
			hostId,
			sessionFile,
			sessionId: ctx.sessionManager.getSessionId(),
			worker,
		});
	},
	connectLocal(): RexConnection {
		return new RexConnection();
	},
	connectRemote(_machine: TerminalMachine): RexConnection {
		throw new Error("Remote Rex machines are not supported on this backend.");
	},
};
