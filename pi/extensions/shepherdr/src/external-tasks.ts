import { fileURLToPath } from "node:url";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	appendExternalTaskEvent,
	externalAssignments,
	externalTasks,
	type ExternalAssignment,
	type ExternalBackend,
	type ExternalHarness,
} from "./agy-board.js";
import { sendPolicyMessage } from "./delivery.js";
import { checkExternalProcessState } from "./external-exit.js";
import {
	authenticateDirectCaller,
	findDirectAssignment,
	isPositiveSafeInt,
	sameAssignment,
	sendExternalNotice,
	UUID_RE,
	verifyExternalProcessIdentity,
} from "./external-turns.js";
import type { AgentFleet } from "./fleet/index.js";
import { sourceAttributes, xml } from "./messages/attribution.js";
import { MonitorEvents } from "./monitor-events.js";
import { MAX_PEER_FRAME_BYTES } from "./remote/shepherdr-peer.mjs";
import type { BackendConnection } from "./rex/backend.js";
import { isRexSelected } from "./rex/env.js";

const TASK_RESULT_TYPE = "shepherdr-external-task-result";
const DEFAULT_EXTERNAL_WAIT_TIMEOUT_MS = 10 * 60_000;

interface ExternalTaskSettlement {
	taskId: string;
	target: string;
	name: string;
	harness: ExternalHarness;
	status: "done" | "blocked" | "exited";
	message?: string;
}

type ExternalWaitOutcome =
	| { kind: "settled"; settlement: ExternalTaskSettlement }
	| { kind: "timeout" };

interface ExternalWaiter {
	taskId: string;
	target: string;
	resolve: (value: ExternalWaitOutcome) => void;
	reject: (error: Error) => void;
	cleanup: () => void;
}

interface ExternalTaskRuntime {
	waiters: Map<string, ExternalWaiter>;
	activeSubmissions: Set<string>;
	refreshExitWatch: () => void;
}

const taskRuntimes = new WeakMap<ExtensionAPI, ExternalTaskRuntime>();

function getTaskRuntime(pi: ExtensionAPI): ExternalTaskRuntime {
	let runtime = taskRuntimes.get(pi);
	if (!runtime) {
		runtime = {
			waiters: new Map(),
			activeSubmissions: new Set(),
			refreshExitWatch: () => {},
		};
		taskRuntimes.set(pi, runtime);
	}
	return runtime;
}

function shellQuote(value: string): string {
	return "'" + value.replaceAll("'", "'\\''") + "'";
}

function activeExternalTasks(
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
): Array<[string, ExternalAssignment]> {
	return [...externalAssignments(ctx, backend, machine)].filter(
		([, assignment]) =>
			assignment.direct === true &&
			assignment.stopId !== undefined &&
			isPositiveSafeInt(assignment.pid) &&
			assignment.task?.state === "active",
	);
}

function formatTaskResult(settlement: ExternalTaskSettlement): string {
	const attributes = sourceAttributes({
		harness: settlement.harness,
		name: settlement.name,
		terminal: settlement.target,
		task: settlement.taskId,
		status: settlement.status,
	});
	const body = settlement.message ?? "Worker exited before completing task.";
	return `<herdr_agent_task_result ${attributes}>\n${xml(body)}\n</herdr_agent_task_result>`;
}

function rejectAllWaiters(runtime: ExternalTaskRuntime, reason: string) {
	for (const [stopId, waiter] of runtime.waiters) {
		runtime.waiters.delete(stopId);
		waiter.cleanup();
		waiter.reject(new Error(reason));
	}
}

function settleTaskWaiterOrReport(
	pi: ExtensionAPI,
	runtime: ExternalTaskRuntime,
	stopId: string,
	settlement: ExternalTaskSettlement,
) {
	const waiter = runtime.waiters.get(stopId);
	if (waiter && waiter.taskId === settlement.taskId) {
		runtime.waiters.delete(stopId);
		waiter.cleanup();
		waiter.resolve({ kind: "settled", settlement });
		return;
	}
	sendPolicyMessage(
		pi,
		{
			customType: TASK_RESULT_TYPE,
			display: true,
			details: {
				taskId: settlement.taskId,
				target: settlement.target,
				status: settlement.status,
			},
			content: formatTaskResult(settlement),
		},
		{ deliverAs: "steer", triggerTurn: true },
	);
}

export async function handleExternalComplete(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	fleet: AgentFleet,
	isRunning: () => boolean,
	request: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<unknown> {
	const stopId = request["stopId"];
	const taskId = request["taskId"];
	const status = request["status"];
	const message = request["message"];
	if (typeof stopId !== "string" || !UUID_RE.test(stopId))
		throw new Error("Invalid external worker stopId");
	if (typeof taskId !== "string" || !UUID_RE.test(taskId))
		throw new Error("Invalid taskId");
	if (status !== "done" && status !== "blocked")
		throw new Error("Task status must be done or blocked");
	if (
		typeof message !== "string" ||
		!message.trim() ||
		Buffer.byteLength(message) > MAX_PEER_FRAME_BYTES
	)
		throw new Error("Completion message must be non-empty and within limits");

	const { backend, machine, caller } = await authenticateDirectCaller(
		ctx,
		fleet,
		stopId,
		signal,
	);
	const currentTask = externalTasks(ctx, backend, machine).get(stopId);
	if (!currentTask || currentTask.taskId !== taskId)
		throw new Error("Task is not active on this session branch");
	if (currentTask.state !== "active") {
		if (currentTask.state === status && currentTask.summary === message)
			return { ok: true, taskId, status, duplicate: true };
		throw new Error(`Task already settled as ${currentTask.state}`);
	}

	const runtime = getTaskRuntime(pi);
	const hasWaiter = runtime.waiters.get(stopId)?.taskId === taskId;
	if (!hasWaiter && !ctx.isIdle() && !isRunning())
		throw new Error(
			"Parent is changing context; retry completion after it settles",
		);

	appendExternalTaskEvent(pi, ctx, backend, machine, stopId, {
		taskId,
		state: status,
		summary: message,
	});
	runtime.refreshExitWatch();
	settleTaskWaiterOrReport(pi, runtime, stopId, {
		taskId,
		target: caller.terminal,
		name: caller.assignment.name,
		harness: caller.assignment.harness,
		status,
		message,
	});
	return { ok: true, taskId, status };
}

export async function sendExternalTask(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	fleet: AgentFleet,
	target: string,
	assignment: ExternalAssignment,
	taskText: string,
	wait: boolean,
	signal: AbortSignal,
	timeoutMs = DEFAULT_EXTERNAL_WAIT_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
	if (!assignment.direct || !assignment.stopId)
		throw new Error(
			"Tasks require a direct external worker with explicit completion support.",
		);
	if (!isPositiveSafeInt(assignment.pid))
		throw new Error(
			"External worker lacks persisted launch identity; send message instead.",
		);
	if (!ctx.sessionManager.getSessionFile())
		throw new Error(
			"External tasks require a saved parent Pi session for explicit completion.",
		);
	const stopId = assignment.stopId;
	const backend: ExternalBackend = isRexSelected() ? "rex" : "core";
	const machine = fleet.localMachine();
	const client = fleet.connected().client;
	const parentSessionId = ctx.sessionManager.getSessionId();
	const runtime = getTaskRuntime(pi);
	if (runtime.activeSubmissions.has(stopId))
		throw new Error("A task is already being dispatched to this worker");
	if (externalTasks(ctx, backend, machine).get(stopId)?.state === "active")
		throw new Error(
			"Worker already has an active task; wait for completion or send a message update instead",
		);
	if (wait && runtime.waiters.has(stopId))
		throw new Error("Worker already has an active waiter");

	runtime.activeSubmissions.add(stopId);
	const taskId = crypto.randomUUID();
	const cliPath = fileURLToPath(
		new URL("./external-peer-cli.mjs", import.meta.url),
	);
	let delivery: "queued" | "wake_sent";
	try {
		const live = await verifyExternalProcessIdentity(
			client,
			machine,
			target,
			assignment,
			signal,
		);
		if (!live)
			throw new Error(
				`External worker ${target} is not live or failed identity verification`,
			);
		const caller = { terminal: target, assignment };
		if (
			ctx.sessionManager.getSessionId() !== parentSessionId ||
			!sameAssignment(
				caller,
				findDirectAssignment(ctx, backend, machine, stopId),
			)
		)
			throw new Error("Parent session branch changed; retry after it settles");
		if (externalTasks(ctx, backend, machine).get(stopId)?.state === "active")
			throw new Error(
				"Worker already has an active task; wait for completion or send a message update instead",
			);

		appendExternalTaskEvent(pi, ctx, backend, machine, stopId, {
			taskId,
			state: "active",
		});
		runtime.refreshExitWatch();

		// Reserve wait intent before publishing so a fast completion settles the waiter without steering.
		let settlementPromise: Promise<ExternalWaitOutcome> | undefined;
		let earlyRejection: unknown;
		let rejectedEarly = false;
		const releaseWaiter = () => {
			const existing = runtime.waiters.get(stopId);
			if (existing && existing.taskId === taskId) {
				runtime.waiters.delete(stopId);
				existing.cleanup();
			}
		};
		if (wait) {
			settlementPromise = new Promise<ExternalWaitOutcome>(
				(resolve, reject) => {
					const detach = (
						outcome: { kind: "timeout" } | { kind: "error"; error: Error },
					) => {
						if (runtime.waiters.get(stopId)?.taskId !== taskId) return;
						runtime.waiters.delete(stopId);
						cleanup();
						if (outcome.kind === "timeout") {
							resolve({ kind: "timeout" });
							return;
						}
						rejectedEarly = true;
						earlyRejection = outcome.error;
						reject(outcome.error);
					};
					const onAbort = () =>
						detach({
							kind: "error",
							error:
								signal.reason instanceof Error
									? signal.reason
									: new Error(
											`Wait cancelled for task ${taskId}; task remains active. Do not resend.`,
										),
						});
					const timer = setTimeout(() => {
						detach({ kind: "timeout" });
					}, timeoutMs);
					timer.unref();
					const cleanup = () => {
						clearTimeout(timer);
						signal.removeEventListener("abort", onAbort);
					};
					runtime.waiters.set(stopId, {
						taskId,
						target,
						resolve,
						reject: (error) => {
							rejectedEarly = true;
							earlyRejection = error;
							reject(error);
						},
						cleanup,
					});
					signal.addEventListener("abort", onAbort, { once: true });
					if (signal.aborted) onAbort();
				},
			);
			void settlementPromise.catch(() => undefined);
		}

		const noticeText = [
			`[task ${taskId}]`,
			taskText,
			"",
			"When finished or blocked, report explicitly (Stop does NOT settle this task):",
			assignment.harness === "claude"
				? "Use mcp__shepherdr__complete."
				: 'Use call_mcp_tool with ServerName "shepherdr_peer" and ToolName "complete".',
			`Arguments: task "${taskId}", status done or blocked, and message. Only if unavailable use CLI:`,
			`node ${shellQuote(cliPath)} complete --task ${taskId} --status done --message <text> (substitute blocked if blocked, or use --stdin).`,
		].join("\n");
		let published = false;
		const assertActive = () => {
			if (
				ctx.sessionManager.getSessionId() !== parentSessionId ||
				!sameAssignment(
					caller,
					findDirectAssignment(ctx, backend, machine, stopId),
				) ||
				externalTasks(ctx, backend, machine).get(stopId)?.taskId !== taskId ||
				externalTasks(ctx, backend, machine).get(stopId)?.state !== "active"
			)
				throw new Error("Task or branch changed before notice publication");
		};
		try {
			delivery = await sendExternalNotice(
				ctx,
				client,
				target,
				assignment.harness,
				stopId,
				noticeText,
				signal,
				{
					sender: {
						from: "/" + parentSessionId,
						kind: "task",
						task: taskId,
					},
					beforePublish: assertActive,
					onPublished: () => {
						published = true;
					},
				},
			);
		} catch (error) {
			releaseWaiter();
			if (!published) {
				if (
					ctx.sessionManager.getSessionId() === parentSessionId &&
					externalTasks(ctx, backend, machine).get(stopId)?.taskId === taskId &&
					externalTasks(ctx, backend, machine).get(stopId)?.state === "active"
				) {
					appendExternalTaskEvent(pi, ctx, backend, machine, stopId, {
						taskId,
						state: "failed_pre_publish",
					});
					runtime.refreshExitWatch();
				}
				throw rejectedEarly ? earlyRejection : error;
			}
			throw new Error(
				`Task ${taskId} notice queued; wake unconfirmed. Do not resend blindly. Inspect ${target}.`,
				{ cause: error },
			);
		}
		if (
			ctx.sessionManager.getSessionId() === parentSessionId &&
			externalTasks(ctx, backend, machine).get(stopId)?.taskId === taskId &&
			externalTasks(ctx, backend, machine).get(stopId)?.state === "active"
		) {
			appendExternalTaskEvent(pi, ctx, backend, machine, stopId, {
				taskId,
				state: "active",
				delivery,
			});
		}

		if (!settlementPromise) {
			return {
				delegated: true,
				machine: "local",
				target,
				name: assignment.name,
				harness: assignment.harness,
				taskId,
				status: "working",
				delivery,
				next: "Completion requires explicit external-complete CLI call (Stop does NOT settle tasks). Watch remains independent.",
			};
		}

		const outcome = await settlementPromise;
		if (outcome.kind === "timeout") {
			return {
				delegated: true,
				machine: "local",
				target,
				name: assignment.name,
				harness: assignment.harness,
				taskId,
				status: "unconfirmed",
				next: `Timed out waiting for task ${taskId} on ${target}; wait detached and task remains active. Later completion reports asynchronously. Do not resend.`,
			};
		}
		const { settlement } = outcome;
		return {
			delegated: true,
			machine: "local",
			target: settlement.target,
			name: settlement.name,
			harness: settlement.harness,
			taskId: settlement.taskId,
			status: settlement.status,
			...(settlement.message !== undefined
				? { reply: settlement.message }
				: {}),
		};
	} finally {
		runtime.activeSubmissions.delete(stopId);
	}
}

export function registerExternalTasks(pi: ExtensionAPI, fleet: AgentFleet) {
	const taskRuntime = getTaskRuntime(pi);
	let exitEvents: MonitorEvents | undefined;
	let exitEventsClient: BackendConnection | undefined;
	let unsubscribeFleet: (() => void) | undefined;
	let activeCtx: ExtensionContext | undefined;
	let running = false;
	let busyExitPending = false;
	let exitCheckTask: Promise<void> | undefined;
	let exitCheckDirty = false;
	let reconcileBusyExits: () => void = () => {};

	function close() {
		unsubscribeFleet?.();
		unsubscribeFleet = undefined;
		exitEvents?.stop();
		exitEvents = undefined;
		exitEventsClient = undefined;
		activeCtx = undefined;
		running = false;
		busyExitPending = false;
		exitCheckDirty = false;
		taskRuntime.refreshExitWatch = () => {};
		reconcileBusyExits = () => {};
	}

	pi.on("session_start", () => {
		running = false;
	});
	pi.on("before_agent_start", () => {
		running = true;
	});
	pi.on("agent_settled", () => {
		running = false;
		if (busyExitPending) {
			busyExitPending = false;
			reconcileBusyExits();
		}
	});
	pi.on("session_shutdown", () => {
		rejectAllWaiters(
			taskRuntime,
			"Session shut down while waiting for external task; task remains active on its branch.",
		);
		close();
	});
	pi.on("session_tree", () => {
		busyExitPending = false;
		exitCheckDirty = false;
		rejectAllWaiters(
			taskRuntime,
			"Session branch changed while waiting for external task; task remains active on its branch.",
		);
		taskRuntime.refreshExitWatch();
	});
	pi.on("resources_discover", (_event, ctx) => {
		close();
		activeCtx = ctx;
		const warn = (error: unknown) =>
			ctx.ui.notify(
				"External worker task monitoring: " + String(error),
				"warning",
			);
		const backend = (): ExternalBackend => (isRexSelected() ? "rex" : "core");

		const runExitCheckPass = async (): Promise<void> => {
			if (activeCtx !== ctx) return;
			const currentBackend = backend();
			let machine: string;
			let client: BackendConnection;
			try {
				machine = fleet.localMachine();
				client = fleet.connected().client;
			} catch {
				return;
			}
			const parentSessionId = ctx.sessionManager.getSessionId();
			const active = activeExternalTasks(ctx, currentBackend, machine);
			await Promise.all(
				active.map(async ([terminal, assignment]) => {
					const stopId = assignment.stopId!;
					const taskId = assignment.task!.taskId;
					const state = await checkExternalProcessState(client, terminal, {
						pid: assignment.pid!,
						...(assignment.createdMs !== undefined
							? { createdMs: assignment.createdMs }
							: {}),
					});
					// Only settle on verified exit, never on transport failure or unknown state.
					if (state !== "exited") return;
					if (
						activeCtx !== ctx ||
						ctx.sessionManager.getSessionId() !== parentSessionId
					)
						return;
					const current = externalAssignments(ctx, currentBackend, machine).get(
						terminal,
					);
					if (
						!current ||
						!current.direct ||
						current.stopId !== stopId ||
						current.task?.taskId !== taskId ||
						current.task.state !== "active"
					)
						return;
					const hasWaiter = taskRuntime.waiters.get(stopId)?.taskId === taskId;
					if (!hasWaiter && !ctx.isIdle() && !running) {
						busyExitPending = true;
						return;
					}
					appendExternalTaskEvent(pi, ctx, currentBackend, machine, stopId, {
						taskId,
						state: "exited",
						summary: "Worker exited before completing task.",
					});
					settleTaskWaiterOrReport(pi, taskRuntime, stopId, {
						taskId,
						target: terminal,
						name: current.name,
						harness: current.harness,
						status: "exited",
					});
					taskRuntime.refreshExitWatch();
				}),
			);
		};

		// Serialize whole exit-check passes with a single dirty flag to avoid per-worker recursion.
		const checkActiveExits = async (): Promise<void> => {
			exitCheckDirty = true;
			while (exitCheckDirty && activeCtx === ctx) {
				if (exitCheckTask) {
					await exitCheckTask;
					continue;
				}
				exitCheckDirty = false;
				const pass = runExitCheckPass();
				exitCheckTask = pass;
				try {
					await pass;
				} finally {
					if (exitCheckTask === pass) exitCheckTask = undefined;
				}
			}
		};

		reconcileBusyExits = () => {
			void checkActiveExits().catch(warn);
		};
		taskRuntime.refreshExitWatch = () => {
			if (activeCtx !== ctx) return;
			const currentBackend = backend();
			let client: BackendConnection;
			let machine: string;
			try {
				machine = fleet.localMachine();
				client = fleet.connected().client;
			} catch {
				exitEvents?.stop();
				exitEvents = undefined;
				exitEventsClient = undefined;
				return;
			}
			if (!activeExternalTasks(ctx, currentBackend, machine).length) {
				exitEvents?.stop();
				exitEvents = undefined;
				exitEventsClient = undefined;
				return;
			}
			if (!exitEvents || exitEventsClient !== client) {
				exitEvents?.stop();
				exitEventsClient = client;
				exitEvents = new MonitorEvents({
					client,
					exitOnly: true,
					targets: () =>
						activeCtx === ctx
							? activeExternalTasks(ctx, backend(), machine).map(
									([terminal]) => terminal,
								)
							: [],
					onChange: () => {
						void checkActiveExits().catch(warn);
					},
					reconcile: checkActiveExits,
					onWarning: (issue) => warn(issue.message),
					onRecovered: () => {},
				});
				void exitEvents.start().catch(warn);
				return;
			}
			void exitEvents.refresh().catch(warn);
		};

		unsubscribeFleet = fleet.subscribe(() => {
			taskRuntime.refreshExitWatch();
		});
		taskRuntime.refreshExitWatch();
	});
}
