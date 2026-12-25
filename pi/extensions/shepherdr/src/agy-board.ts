import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { ProcessIdentity } from "./backend.js";
import type { AgentBoard } from "./board/host.js";

export type ExternalHarness = "agy" | "claude";
export type ExternalBackend = "core" | "rex";

export type ExternalTaskState =
	| "active"
	| "done"
	| "blocked"
	| "failed_pre_publish"
	| "exited";

export interface ExternalTaskRecord {
	taskId: string;
	state: ExternalTaskState;
	delivery?: "queued" | "wake_sent";
	summary?: string;
}

export interface ExternalAssignment {
	name: string;
	harness: ExternalHarness;
	thread?: string;
	stopId?: string;
	direct?: true;
	watched?: boolean;
	task?: ExternalTaskRecord;
	pid?: number;
	createdMs?: number;
}

export type ExternalProcessIdentity = ProcessIdentity;

const ENTRY = "shepherdr-external-assignment";
const LEGACY_ENTRY = "shepherdr-agy-assignment";
const WATCH_ENTRY = "shepherdr-external-watch";
const TASK_ENTRY = "shepherdr-external-task";
const TASK_STATES = new Set<ExternalTaskState>([
	"active",
	"done",
	"blocked",
	"failed_pre_publish",
	"exited",
]);

function isExternalHarness(value: unknown): value is ExternalHarness {
	return value === "agy" || value === "claude";
}

function shellQuote(value: string) {
	return "'" + value.replaceAll("'", "'\\''") + "'";
}

function assignmentInstructions(
	name: string,
	parent: string,
	harness: ExternalHarness,
	thread: string | undefined,
	peerCliPath?: string,
	remote = false,
) {
	const directLines = peerCliPath
		? [
				harness === "claude"
					? "Prefer mcp__shepherdr__peers, mcp__shepherdr__send(target, message), mcp__shepherdr__complete(task, status, message)."
					: 'Prefer call_mcp_tool with ServerName "shepherdr_peer" and ToolName "peers", "send" (target, message) or "complete" (task, status, message).',
				"Use CLI only if the tools are unavailable. Never replay an uncertain send.",
				`Direct peers: node ${shellQuote(peerCliPath)} peers`,
				`Direct message: node ${shellQuote(peerCliPath)} send --target <parent|terminal|name> --message <text> (or --stdin). No leading / commands.`,
				`Task completion: node ${shellQuote(peerCliPath)} complete --task <uuid> --status done --message <text> (substitute blocked if blocked, or use --stdin). Stop does NOT settle delegated tasks.`,
			]
		: [];
	if (thread === undefined) {
		return [
			`You are ${name}. Your parent is /${parent}.`,
			"No shared Board thread is assigned for this run.",
			...directLines,
			"Report the final result or any blocker in this terminal. Start your final reply with [result] and any blocker reply with [blocked].",
		].join("\n");
	}
	const tool =
		harness === "claude"
			? "Use native MCP tools mcp__agent_comms__board and mcp__agent_comms__notes."
			: 'Use call_mcp_tool with ServerName "agent-comms_agent_comms" and ToolName "board" or "notes". These are tools, not MCP resources.';
	return [
		`You are ${name}. Your parent is /${parent}.`,
		tool,
		"Use the explicit Agent Comms session reference provided by your stock agent-comms hook.",
		`Shared discussion: Board thread ${thread}. Use it for peer coordination and read it when relevant. Do not close it.`,
		...directLines,
		remote
			? "Post your final result or blocker to Board thread " +
				thread +
				" and summarize it in your final answer."
			: "End your turn with the result or blocker in your final answer. No separate completion post is needed.",
	].join("\n");
}

export async function prepareExternalAssignment(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	board: AgentBoard,
	name: string,
	harness: ExternalHarness,
	backend: ExternalBackend,
	machine: string,
	requested?: string,
	peerCliPath?: string,
	remote = false,
): Promise<{
	thread: string | undefined;
	instructions: string;
	record(
		terminal: string,
		stopId: string | undefined,
		identity?: ExternalProcessIdentity,
	): boolean;
}> {
	const parent = ctx.sessionManager.getSessionId();
	const anchor = ctx.sessionManager.getLeafId();
	const server = board.serverEnabled(ctx);
	if (requested !== undefined && !server)
		throw new Error("External Board threads require server Board mode");
	let thread: string | undefined;
	if (server) {
		const label = harness === "agy" ? "AGY" : "Claude";
		const result = await board.execute(
			ctx,
			requested !== undefined
				? {
						action: "reply",
						thread: requested,
						text: `Assigning ${label} worker ${name}.`,
					}
				: {
						action: "post",
						channel: "shepherdr",
						text: `Assigning ${label} worker ${name}.`,
					},
			crypto.randomUUID(),
		);
		if (
			!result ||
			typeof result !== "object" ||
			!("thread_id" in result) ||
			typeof result.thread_id !== "string"
		)
			throw new Error("Board did not return the assignment thread");
		thread = result.thread_id;
	}
	return {
		thread,
		instructions: assignmentInstructions(
			name,
			parent,
			harness,
			thread,
			peerCliPath,
			remote,
		),
		record(
			terminal: string,
			stopId: string | undefined,
			identity?: ExternalProcessIdentity,
		) {
			if (
				parent !== ctx.sessionManager.getSessionId() ||
				(anchor &&
					!ctx.sessionManager.getBranch().some((entry) => entry.id === anchor))
			)
				return false;
			pi.appendEntry(ENTRY, {
				parent,
				...(stopId !== undefined ? { stopId, direct: true } : {}),
				terminal,
				name,
				harness,
				backend,
				machine,
				...(identity
					? {
							pid: identity.pid,
							...(identity.createdMs !== undefined
								? { createdMs: identity.createdMs }
								: {}),
						}
					: {}),
				...(thread !== undefined ? { thread } : {}),
			});
			return true;
		},
	};
}

export function setExternalWatch(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
	stopId: string,
	enabled: boolean,
) {
	pi.appendEntry(WATCH_ENTRY, {
		parent: ctx.sessionManager.getSessionId(),
		backend,
		machine,
		stopId,
		enabled,
	});
}

export function appendExternalTaskEvent(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
	stopId: string,
	record: ExternalTaskRecord,
) {
	pi.appendEntry(TASK_ENTRY, {
		parent: ctx.sessionManager.getSessionId(),
		backend,
		machine,
		stopId,
		taskId: record.taskId,
		state: record.state,
		...(record.delivery !== undefined ? { delivery: record.delivery } : {}),
		...(record.summary !== undefined ? { summary: record.summary } : {}),
	});
}

export function externalTasks(
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
): Map<string, ExternalTaskRecord> {
	const parent = ctx.sessionManager.getSessionId();
	const tasks = new Map<string, ExternalTaskRecord>();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== TASK_ENTRY) continue;
		const data: unknown = entry.data;
		if (!data || typeof data !== "object") continue;
		const record = data as Record<string, unknown>;
		if (
			record["parent"] !== parent ||
			record["backend"] !== backend ||
			record["machine"] !== machine
		)
			continue;
		const stopId = record["stopId"];
		const taskId = record["taskId"];
		const state = record["state"];
		if (
			typeof stopId !== "string" ||
			!/^[0-9a-f-]{36}$/.test(stopId) ||
			typeof taskId !== "string" ||
			!/^[0-9a-f-]{36}$/.test(taskId) ||
			typeof state !== "string" ||
			!TASK_STATES.has(state as ExternalTaskState)
		)
			continue;
		const delivery = record["delivery"];
		const summary = record["summary"];
		tasks.set(stopId, {
			taskId,
			state: state as ExternalTaskState,
			...(delivery === "queued" || delivery === "wake_sent"
				? { delivery }
				: {}),
			...(typeof summary === "string" ? { summary } : {}),
		});
	}
	return tasks;
}

export function externalAssignments(
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
	includeLegacy = true,
): Map<string, ExternalAssignment> {
	const parent = ctx.sessionManager.getSessionId();
	const assignments = new Map<string, ExternalAssignment>();
	const watches = new Map<string, boolean>();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom") continue;
		const data: unknown = entry.data;
		if (!data || typeof data !== "object") continue;
		const record = data as Record<string, unknown>;
		if (record["parent"] !== parent) continue;
		if (entry.customType === WATCH_ENTRY) {
			const stopId = record["stopId"];
			const enabled = record["enabled"];
			if (
				record["backend"] === backend &&
				record["machine"] === machine &&
				typeof stopId === "string" &&
				/^[0-9a-f-]{36}$/.test(stopId) &&
				typeof enabled === "boolean"
			)
				watches.set(stopId, enabled);
			continue;
		}
		if (entry.customType !== ENTRY && entry.customType !== LEGACY_ENTRY)
			continue;
		const terminal = record["terminal"];
		const name = record["name"];
		if (typeof terminal !== "string" || typeof name !== "string") continue;
		if (entry.customType === LEGACY_ENTRY) {
			if (!includeLegacy) continue;
			const thread = record["thread"];
			if (typeof thread !== "string") continue;
			assignments.set(terminal, { name, harness: "agy", thread });
			continue;
		}
		const harness = record["harness"];
		const thread = record["thread"];
		if (
			record["backend"] !== backend ||
			record["machine"] !== machine ||
			!isExternalHarness(harness) ||
			(thread !== undefined && typeof thread !== "string")
		)
			continue;
		const pid = record["pid"];
		const createdMs = record["createdMs"];
		const stopId =
			typeof record["stopId"] === "string" &&
			/^[0-9a-f-]{36}$/.test(record["stopId"])
				? record["stopId"]
				: undefined;
		const direct = stopId !== undefined && record["direct"] === true;
		assignments.set(terminal, {
			name,
			harness,
			...(stopId !== undefined
				? {
						stopId,
						...(direct ? { direct: true as const } : {}),
					}
				: {}),
			...(typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0
				? { pid }
				: {}),
			...(typeof createdMs === "number" &&
			Number.isSafeInteger(createdMs) &&
			createdMs >= 0
				? { createdMs }
				: {}),
			...(typeof thread === "string" ? { thread } : {}),
		});
	}
	const tasks = externalTasks(ctx, backend, machine);
	for (const assignment of assignments.values()) {
		if (assignment.direct && assignment.stopId) {
			assignment.watched = watches.get(assignment.stopId) ?? true;
			const task = tasks.get(assignment.stopId);
			if (task) assignment.task = task;
		}
	}
	return assignments;
}
