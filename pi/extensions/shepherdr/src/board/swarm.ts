import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { BoardRuntime } from "@howaboua/pi-agent-comms/runtime";
import type { AgentFleet } from "../fleet/index.js";
import { binding } from "./records.js";
import {
	registerSwarmDashboard,
	type ExternalSwarmBridge,
	type SwarmWorker,
} from "./swarm-dashboard.js";

export function registerSwarm(
	pi: ExtensionAPI,
	fleet: AgentFleet,
	board: BoardRuntime,
	externalBridge?: () => ExternalSwarmBridge | undefined,
) {
	const swarm = board.swarm;
	if (!swarm) return;
	let serverSwarmThread: string | undefined;
	const activeThread = () => serverSwarmThread ?? swarm.thread;
	const stopServerSwarm = () => {
		serverSwarmThread = undefined;
	};
	const dashboard = registerSwarmDashboard(
		pi,
		fleet,
		swarm,
		externalBridge,
		stopServerSwarm,
	);
	pi.on("session_start", stopServerSwarm);
	pi.on("session_tree", stopServerSwarm);
	pi.on("session_shutdown", stopServerSwarm);
	let starting = false;
	pi.registerCommand("swarm", {
		description:
			"View the swarm board, start with /swarm <task> or stop with /swarm stop",
		handler: async (args, ctx) => {
			const task = args.trim();
			if (starting) return ctx.ui.notify("Swarm is starting.", "warning");
			if (!task) return dashboard.open(ctx);
			if (task === "stop") {
				if (!activeThread()) return ctx.ui.notify("No active swarm.", "info");
				if (serverSwarmThread) {
					serverSwarmThread = undefined;
					dashboard.stop(ctx);
				} else {
					swarm.stop();
				}
				return ctx.ui.notify(
					"Swarm wake-ups off. Running agents continue.",
					"info",
				);
			}
			if (activeThread())
				return ctx.ui.notify(
					`Swarm active: ${activeThread()}. Use /swarm stop to end wake-ups.`,
					"info",
				);
			if (!ctx.isIdle())
				return ctx.ui.notify("Wait for the current turn to finish.", "warning");
			if (!fleet.isActive())
				return ctx.ui.notify(fleet.inactiveError().message, "error");
			const mode = board.mode(ctx);
			if (mode === "off")
				return ctx.ui.notify(
					"Swarm needs Board enabled. Use /board on or /board server.",
					"warning",
				);
			if (
				(mode === "on" && binding(ctx).upstream) ||
				!ctx.sessionManager.getSessionFile()
			)
				return ctx.ui.notify(
					"Start a swarm in the saved Board owner session.",
					"warning",
				);

			starting = true;
			try {
				const session = ctx.sessionManager.getSessionId();
				const post = await board.execute(
					ctx,
					{ action: "post", channel: "swarm", text: task },
					crypto.randomUUID(),
				);
				if (
					ctx.sessionManager.getSessionId() !== session ||
					!ctx.isIdle() ||
					board.mode(ctx) !== mode
				)
					throw new Error("Session changed before swarm kickoff.");
				if (
					!post ||
					typeof post !== "object" ||
					!("thread_id" in post) ||
					typeof post.thread_id !== "string"
				)
					throw new Error("Board returned no swarm thread.");
				const thread = post.thread_id;
				if (mode === "server") {
					serverSwarmThread = thread;
					externalBridge?.()?.ensureSynced?.(ctx);
				} else {
					swarm.start(thread);
				}
				dashboard.start(ctx, thread, task, mode);
				pi.sendUserMessage(
					[
						`Coordinate this task with agents. Give each worker a distinct scope and spawn with board_thread_id="${thread}".`,
						"Share decisions and blockers in that thread. Explicit notify wakes idle participants; use it only when action is needed. Wait for automatic reports, integrate and verify the work, then mark the thread completed or abandoned.",
						task,
					].join("\n\n"),
				);
			} catch (error) {
				serverSwarmThread = undefined;
				swarm.stop();
				ctx.ui.notify(String(error), "error");
			} finally {
				starting = false;
			}
		},
	});
	return {
		get thread() {
			return activeThread();
		},
		join(thread: string, worker: SwarmWorker) {
			if (!serverSwarmThread) swarm.join(thread, worker.agent);
			dashboard.join(thread, worker);
		},
	};
}
