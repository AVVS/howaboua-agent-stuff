import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	defaultBoardArchivePath,
	normalizeServerUrl,
	resolveCommsArchiveEnv,
	resolveCommsClientConnection,
	type HubEventRecord,
	type HubWorkerRecord,
	type RegisterHubWorkerResult,
} from "@howaboua/agent-comms-core";
import {
	appendExternalTaskEvent,
	externalAssignments,
	externalTasks,
	setExternalWatch,
	type ExternalAssignment,
	type ExternalBackend,
	type ExternalHarness,
	type ExternalHubRecordMeta,
	type ExternalProcessIdentity,
} from "./agy-board.js";
import {
	checkProcessState,
	compareProcessIdentity,
	isPositiveSafeInt,
	type TerminalBackend,
} from "./backend.js";
import type { AgentBoard } from "./board/host.js";
import type { ExternalSwarmBridge } from "./board/swarm-dashboard.js";
import {
	resolveRemoteHubUrlForHost,
	type RemoteHostIdentity,
} from "./command-config.js";
import { sendPolicyMessage } from "./delivery.js";
import {
	createHubBackendClient,
	HubHttpError,
	hubTargetKey,
	type HubBackendClient,
	type HubSubscription,
	type HubTarget,
} from "./external-hub-client.js";
import type { AgentFleet, ConnectedMachine } from "./fleet/index.js";
import {
	validateHubUrl,
	validateRemoteHubConfig,
	type LocalHubEnvConfig,
} from "./harness.js";
import { HubWakeAdapter, type WakeTarget } from "./hub-wake-adapter.js";
import { sourceAttributes, xml } from "./messages/attribution.js";
import { MonitorEvents } from "./monitor-events.js";
import type { AgentStatus } from "./types.js";

const TURN_TYPE = "shepherdr-external-turn";
const SUPPRESSED_TYPE = "shepherdr-external-turn-suppressed";
const TASK_RESULT_TYPE = "shepherdr-external-task-result";
const TASK_ENTRY = "shepherdr-external-task";
const DEFAULT_EXTERNAL_WAIT_TIMEOUT_MS = 10 * 60_000;

function safeNormalizeUrl(url: string): string {
	try {
		return normalizeServerUrl(url.trim());
	} catch {
		return url.trim().replace(/\/+$/, "");
	}
}

async function probeHubHealth(
	url: string,
	signal?: AbortSignal,
): Promise<boolean> {
	const timeout = AbortSignal.timeout(500);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		const res = await fetch(url + "/health", {
			method: "GET",
			signal: combined,
		});
		await res.body?.cancel().catch(() => undefined);
		return res.ok;
	} catch {
		return false;
	}
}

export async function readExternalProcessIdentity(
	client: TerminalBackend,
	target: string,
	signal?: AbortSignal,
): Promise<ExternalProcessIdentity> {
	const probe = await client.probeProcess(target, signal);
	if (probe.status === "unknown" && probe.error) throw probe.error;
	if (
		probe.status !== "live" ||
		!client.hasRequiredProcessIdentity(probe.identity)
	)
		throw new Error("Worker launch identity unavailable");
	return probe.identity;
}

export async function verifyExternalProcessIdentity(
	client: TerminalBackend,
	hostId: string,
	target: string,
	assignment: ExternalAssignment,
	signal?: AbortSignal,
): Promise<boolean> {
	if (!client.hasRequiredProcessIdentity(assignment)) return false;
	try {
		const probe = await client.probeProcess(target, signal, hostId);
		if (probe.status !== "live") return false;
		return (
			compareProcessIdentity(
				{
					pid: assignment.pid!,
					...(assignment.createdMs !== undefined
						? { createdMs: assignment.createdMs }
						: {}),
				},
				probe.identity,
			) === "live"
		);
	} catch {
		if (signal?.aborted) throw signal.reason;
		return false;
	}
}

export interface ResolvedSpawnHub {
	target: HubTarget;
	envConfig: LocalHubEnvConfig;
	recordMeta: ExternalHubRecordMeta;
}

interface ExternalTaskSettlement {
	taskId: string;
	target: string;
	machine: string;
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

interface TrackedBranchAssignment {
	machineArg: string;
	hostId: string;
	backend: ExternalBackend;
	terminal: string;
	assignment: ExternalAssignment;
	workerId: string;
}

interface ActiveSubscription {
	client: HubBackendClient;
	sub: HubSubscription;
}

interface ExitWatcherEntry {
	client: TerminalBackend;
	machineArg: string;
	hostId: string;
	monitor: MonitorEvents;
}

function defaultLocalHubArchivePath(): string {
	return resolveCommsArchiveEnv() ?? defaultBoardArchivePath();
}

function formatStopTurnContent(
	assignment: { harness: ExternalHarness; name: string; thread?: string },
	terminal: string,
	reply: string | null | undefined,
): string {
	const attributes = sourceAttributes({
		harness: assignment.harness,
		name: assignment.name,
		terminal,
		thread: assignment.thread,
	});
	return reply
		? "<herdr_agent_result " +
				attributes +
				">\n" +
				xml(reply) +
				"\n</herdr_agent_result>"
		: "<herdr_agent_stopped " +
				attributes +
				" /> No final reply captured. Inspect the terminal or assignment thread.";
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
	return (
		"<herdr_agent_task_result " +
		attributes +
		">\n" +
		xml(body) +
		"\n</herdr_agent_task_result>"
	);
}

function formatDelegatedTaskPrompt(
	harness: ExternalHarness,
	taskId: string,
	taskText: string,
): string {
	return [
		"[task " + taskId + "]",
		taskText,
		"",
		"When finished or blocked, report explicitly using the task_id and task_token attributes on this <agent_comms_update> (Stop does NOT settle this task):",
		harness === "claude"
			? "Use mcp__agent_comms__task_complete(task_id, task_token, status, summary)."
			: 'Use call_mcp_tool with ServerName "agent-comms_agent_comms" and ToolName "task_complete" (task_id, task_token, status, summary).',
		"If MCP is unavailable, use CLI: agent-comms task complete --task " +
			taskId +
			" --task-token <task_token> --status done --summary <text> (substitute blocked if blocked, or use --stdin).",
	].join("\n");
}

function seenHubEventSeqs(ctx: ExtensionContext, hubKey: string): Set<number> {
	const seen = new Set<number>();
	for (const entry of ctx.sessionManager.getBranch()) {
		let details: unknown;
		if (
			entry.type === "custom_message" &&
			(entry.customType === TURN_TYPE || entry.customType === TASK_RESULT_TYPE)
		) {
			details = entry.details;
		} else if (
			entry.type === "custom" &&
			(entry.customType === SUPPRESSED_TYPE || entry.customType === TASK_ENTRY)
		) {
			details = entry.data;
		} else {
			continue;
		}
		if (!details || typeof details !== "object") continue;
		const record = details as Record<string, unknown>;
		const seq = record["hubEventSeq"];
		const key = record["hubKey"];
		if (
			typeof seq === "number" &&
			Number.isSafeInteger(seq) &&
			(key === undefined || key === hubKey)
		) {
			seen.add(seq);
		}
	}
	return seen;
}

function latestBranchExternalTurn(
	ctx: ExtensionContext,
	workerId: string,
): string | undefined {
	for (const entry of ctx.sessionManager.getBranch().reverse()) {
		if (entry.type === "custom_message" && entry.customType === TURN_TYPE) {
			const details = entry.details;
			if (
				details &&
				typeof details === "object" &&
				(("workerId" in details && details.workerId === workerId) ||
					("file" in details &&
						typeof details.file === "string" &&
						details.file.startsWith(workerId + ".")))
			)
				return typeof entry.content === "string" ? entry.content : undefined;
			continue;
		}
		if (entry.type === "custom" && entry.customType === SUPPRESSED_TYPE) {
			const data: unknown = entry.data;
			if (
				data &&
				typeof data === "object" &&
				(("workerId" in data && data.workerId === workerId) ||
					("stopId" in data && data.stopId === workerId) ||
					("file" in data &&
						typeof data.file === "string" &&
						data.file.startsWith(workerId + "."))) &&
				"content" in data &&
				typeof data.content === "string"
			)
				return data.content;
		}
	}
	return undefined;
}

function sameTrackedAssignment(
	a: { terminal: string; assignment: ExternalAssignment },
	b: ExternalAssignment | undefined,
): boolean {
	return (
		b !== undefined &&
		a.assignment.workerId === b.workerId &&
		a.assignment.name === b.name &&
		a.assignment.harness === b.harness &&
		a.assignment.pid === b.pid &&
		a.assignment.createdMs === b.createdMs &&
		a.assignment.thread === b.thread
	);
}

export class ExternalHubController {
	private readonly pi: ExtensionAPI;
	private readonly fleet: AgentFleet;
	private readonly board: AgentBoard;
	private readonly waiters = new Map<string, ExternalWaiter>();
	private readonly activeSubmissions = new Set<string>();
	private readonly inFlightTaskIds = new Map<string, string>();
	private readonly callerOwnsWake = new Map<string, number>();
	private readonly pendingExitWorkerIds = new Set<string>();
	private readonly trackedWorkerIds = new Set<string>();
	private readonly workerSessionRefs = new Map<string, string>();
	private readonly changeListeners = new Set<() => void>();
	private readonly boardInvalidationListeners = new Set<() => void>();
	private readonly subscriptions = new Map<string, ActiveSubscription>();
	private readonly exitWatchers = new Map<string, ExitWatcherEntry>();
	private readonly processedSeqs = new Map<string, Set<number>>();
	private readonly deferredEvents: Array<{
		hubKey: string;
		event: HubEventRecord;
	}> = [];
	private wakeAdapter = new HubWakeAdapter();
	private activeCtx: ExtensionContext | undefined;
	private activeSessionId: string | undefined;
	private running = false;
	private busyExitPending = false;
	private exitCheckTask: Promise<void> | undefined;
	private exitCheckDirty = false;
	private unsubscribeFleet: (() => void) | undefined;

	constructor(pi: ExtensionAPI, fleet: AgentFleet, board: AgentBoard) {
		this.pi = pi;
		this.fleet = fleet;
		this.board = board;
		this.registerLifecycle();
		board.setExternalSwarmBridge(this.createSwarmBridge());
	}

	private isActiveSession(ctx: ExtensionContext): boolean {
		return (
			this.activeSessionId !== undefined &&
			ctx.sessionManager.getSessionId() === this.activeSessionId
		);
	}

	private emitChange(): void {
		for (const fn of this.changeListeners) fn();
	}

	private emitBoardInvalidation(): void {
		for (const fn of this.boardInvalidationListeners) fn();
	}

	private acquireCallerWake(workerId: string): void {
		this.callerOwnsWake.set(
			workerId,
			(this.callerOwnsWake.get(workerId) ?? 0) + 1,
		);
	}

	private releaseCallerWake(workerId: string): void {
		const next = (this.callerOwnsWake.get(workerId) ?? 0) - 1;
		if (next <= 0) this.callerOwnsWake.delete(workerId);
		else this.callerOwnsWake.set(workerId, next);
	}

	private resolveTokenForUrl(
		ctx: ExtensionContext,
		normalizedUrl: string,
	): string | undefined {
		const conn = this.board.serverConnection(ctx);
		const boardToken =
			conn && safeNormalizeUrl(conn.url) === normalizedUrl
				? conn.token
				: undefined;
		if (boardToken) return boardToken;
		try {
			return resolveCommsClientConnection({ url: normalizedUrl })?.token;
		} catch {
			return undefined;
		}
	}

	private registerLifecycle(): void {
		this.pi.on("session_start", (_event, ctx) => {
			this.running = false;
			if (this.isActiveSession(ctx)) this.activeCtx = ctx;
		});
		this.pi.on("before_agent_start", (_event, ctx) => {
			this.running = true;
			if (this.isActiveSession(ctx)) this.activeCtx = ctx;
		});
		this.pi.on("agent_settled", () => {
			this.running = false;
			this.flushDeferredEvents();
			if (this.busyExitPending) {
				this.busyExitPending = false;
				void this.checkActiveExits().catch(() => undefined);
			}
		});
		this.pi.on("session_compact", () => {
			this.flushDeferredEvents();
		});
		this.pi.on("agent_end", (_event, ctx) => {
			if (this.isActiveSession(ctx)) this.activeCtx = ctx;
			this.flushDeferredEvents();
			for (const [key, entry] of this.subscriptions) {
				void this.reconcileHubState(key, entry.client).catch(() => undefined);
			}
		});
		this.pi.on("session_tree", (_event, ctx) => {
			this.deferredEvents.length = 0;
			this.processedSeqs.clear();
			this.busyExitPending = false;
			this.exitCheckDirty = false;
			this.rejectAllWaiters(
				"Session branch changed while waiting for external task; task remains active on its branch.",
			);
			if (this.isActiveSession(ctx)) {
				this.activeCtx = ctx;
				this.syncBranchWorkers(ctx);
				for (const [key, entry] of this.subscriptions) {
					void this.reconcileHubState(key, entry.client).catch(() => undefined);
				}
			}
		});
		this.pi.on("session_shutdown", () => {
			this.rejectAllWaiters(
				"Session shut down while waiting for external task; task remains active on its branch.",
			);
			this.closeAll();
		});
		this.pi.on("resources_discover", (_event, ctx) => {
			this.closeAll();
			this.activeCtx = ctx;
			this.activeSessionId = ctx.sessionManager.getSessionId();
			this.wakeAdapter = new HubWakeAdapter();
			this.unsubscribeFleet = this.fleet.subscribe(() => {
				if (this.activeCtx && this.isActiveSession(this.activeCtx)) {
					this.syncBranchWorkers(this.activeCtx);
				}
			});
			this.syncBranchWorkers(ctx);
		});
	}

	private closeAll(): void {
		this.unsubscribeFleet?.();
		this.unsubscribeFleet = undefined;
		for (const entry of this.subscriptions.values()) entry.sub.close();
		this.subscriptions.clear();
		for (const entry of this.exitWatchers.values()) entry.monitor.stop();
		this.exitWatchers.clear();
		this.wakeAdapter.dispose();
		this.trackedWorkerIds.clear();
		this.workerSessionRefs.clear();
		this.inFlightTaskIds.clear();
		this.callerOwnsWake.clear();
		this.pendingExitWorkerIds.clear();
		this.processedSeqs.clear();
		this.deferredEvents.length = 0;
		this.activeCtx = undefined;
		this.activeSessionId = undefined;
		this.running = false;
		this.busyExitPending = false;
		this.exitCheckDirty = false;
	}

	private rejectAllWaiters(reason: string): void {
		for (const [workerId, waiter] of this.waiters) {
			this.waiters.delete(workerId);
			waiter.cleanup();
			waiter.reject(new Error(reason));
		}
	}

	async resolveSpawnHub(
		ctx: ExtensionContext,
		remoteHost: RemoteHostIdentity | undefined,
		signal?: AbortSignal,
	): Promise<ResolvedSpawnHub> {
		if (remoteHost) {
			if (!this.board.serverEnabled(ctx)) {
				throw new Error(
					"Remote external workers require server Board mode with a reachable Agent Comms Hub.",
				);
			}
			const serverConfig = this.board.serverConfig(ctx);
			if (!serverConfig?.url?.trim()) {
				throw new Error(
					"Remote external workers require an Agent Comms Hub server URL. Enable server Board mode and configure a reachable Hub URL (or map this host in remoteHubUrls in pi-shepherdr.json).",
				);
			}
			const controllerUrl = validateHubUrl(serverConfig.url, true);
			const mappedWorkerUrl = resolveRemoteHubUrlForHost(remoteHost);
			const validatedWorker = validateRemoteHubConfig({
				url: mappedWorkerUrl ?? controllerUrl,
				...(serverConfig.boardId ? { boardId: serverConfig.boardId } : {}),
				...(mappedWorkerUrl ? { allowLoopback: true } : {}),
			});
			const token = this.resolveTokenForUrl(ctx, controllerUrl);
			return {
				target: {
					mode: "http",
					url: controllerUrl,
					...(token ? { token } : {}),
					...(validatedWorker.boardId
						? { boardId: validatedWorker.boardId }
						: {}),
				},
				envConfig: {
					mode: "http",
					url: validatedWorker.url,
					...(validatedWorker.boardId
						? { boardId: validatedWorker.boardId }
						: {}),
					...(validatedWorker.allowLoopback ? { allowLoopback: true } : {}),
				},
				recordMeta: {
					hubMode: "http",
					hubUrl: controllerUrl,
					...(validatedWorker.boardId
						? { boardId: validatedWorker.boardId }
						: {}),
				},
			};
		}
		if (this.board.serverEnabled(ctx)) {
			const conn = this.board.serverConnection(ctx);
			if (conn?.url) {
				const url = safeNormalizeUrl(conn.url);
				const token = this.resolveTokenForUrl(ctx, url);
				return {
					target: {
						mode: "http",
						url,
						...(token ? { token } : {}),
						...(conn.boardId ? { boardId: conn.boardId } : {}),
					},
					envConfig: {
						mode: "http",
						url,
						...(conn.boardId ? { boardId: conn.boardId } : {}),
					},
					recordMeta: {
						hubMode: "http",
						hubUrl: url,
						...(conn.boardId ? { boardId: conn.boardId } : {}),
					},
				};
			}
		}
		// When Board is off/native locally, prefer an already-running configured Hub server
		// (avoiding split-brain with shared agy server daemons or agent-comms MCP).
		if (!resolveCommsArchiveEnv()) {
			let configured: ReturnType<typeof resolveCommsClientConnection>;
			try {
				configured = resolveCommsClientConnection();
			} catch {
				configured = undefined;
			}
			if (configured && (await probeHubHealth(configured.url, signal))) {
				return {
					target: {
						mode: "http",
						url: configured.url,
						...(configured.token ? { token: configured.token } : {}),
					},
					envConfig: {
						mode: "http",
						url: configured.url,
					},
					recordMeta: {
						hubMode: "http",
						hubUrl: configured.url,
					},
				};
			}
		}
		const archivePath = defaultLocalHubArchivePath();
		return {
			target: { mode: "local", archivePath },
			envConfig: { mode: "local", archivePath },
			recordMeta: { hubMode: "local", hubArchivePath: archivePath },
		};
	}

	private resolveTargetForAssignment(
		ctx: ExtensionContext,
		assignment: ExternalAssignment,
	): HubTarget {
		if (assignment.hubMode === "http" && assignment.hubUrl) {
			const url = safeNormalizeUrl(assignment.hubUrl);
			const token = this.resolveTokenForUrl(ctx, url);
			return {
				mode: "http",
				url,
				...(token ? { token } : {}),
				...(assignment.boardId ? { boardId: assignment.boardId } : {}),
			};
		}
		if (assignment.hubMode === "local" && assignment.hubArchivePath) {
			return { mode: "local", archivePath: assignment.hubArchivePath };
		}
		if (this.board.serverEnabled(ctx)) {
			const conn = this.board.serverConnection(ctx);
			if (conn?.url) {
				const url = safeNormalizeUrl(conn.url);
				const token = this.resolveTokenForUrl(ctx, url);
				return {
					mode: "http",
					url,
					...(token ? { token } : {}),
					...(conn.boardId ? { boardId: conn.boardId } : {}),
				};
			}
		}
		return { mode: "local", archivePath: defaultLocalHubArchivePath() };
	}

	private getClient(target: HubTarget): HubBackendClient {
		const key = hubTargetKey(target);
		const existing = this.subscriptions.get(key);
		if (existing) return existing.client;
		return createHubBackendClient(target);
	}

	private listBranchAssignments(
		ctx: ExtensionContext,
	): TrackedBranchAssignment[] {
		const results: TrackedBranchAssignment[] = [];
		if (!this.fleet.isActive()) return results;
		const seenMachines = new Set<string>();
		for (const status of this.fleet.statuses()) {
			if (status.status !== "connected") continue;
			const isPrimaryLocal = status.id === "local";
			if (status.local && !isPrimaryLocal) continue;
			let connected: ConnectedMachine;
			try {
				connected = this.fleet.connected(status.id);
			} catch {
				continue;
			}
			if (!isPrimaryLocal && connected.client.kind !== "rex") continue;
			const hostId = isPrimaryLocal
				? this.fleet.localMachine()
				: connected.machine;
			const dedupeKey = connected.client.kind + "\0" + hostId;
			if (seenMachines.has(dedupeKey)) continue;
			seenMachines.add(dedupeKey);
			const assignments = externalAssignments(
				ctx,
				connected.client.kind,
				hostId,
				isPrimaryLocal,
			);
			for (const [terminal, assignment] of assignments) {
				if (!assignment.direct || !assignment.workerId) continue;
				results.push({
					machineArg: status.id,
					hostId,
					backend: connected.client.kind,
					terminal,
					assignment,
					workerId: assignment.workerId,
				});
			}
		}
		return results;
	}

	private findTrackedByWorkerId(
		ctx: ExtensionContext,
		workerId: string,
	): TrackedBranchAssignment | undefined {
		return this.listBranchAssignments(ctx).find(
			(item) => item.workerId === workerId,
		);
	}

	private buildWakeTarget(
		ctx: ExtensionContext,
		item: TrackedBranchAssignment,
		hubClient: HubBackendClient,
	): WakeTarget | undefined {
		if (!isPositiveSafeInt(item.assignment.pid)) return undefined;
		let connected: ConnectedMachine;
		try {
			connected = this.fleet.connected(item.machineArg);
		} catch {
			return undefined;
		}
		return {
			workerId: item.workerId,
			hostId: item.hostId,
			backend: connected.client,
			terminalId: item.terminal,
			harness: item.assignment.harness,
			identity: {
				pid: item.assignment.pid,
				...(item.assignment.createdMs !== undefined
					? { createdMs: item.assignment.createdMs }
					: {}),
			},
			hasPendingWork: async (signal) => {
				try {
					const res = await hubClient.listWorkers(
						{ worker_id: item.workerId },
						signal,
					);
					const worker = res.workers[0];
					return Boolean(
						worker &&
						worker.state === "active" &&
						(worker.pending_inbox_count > 0 || worker.pending_board_count > 0),
					);
				} catch {
					return false;
				}
			},
			onWorkerExited: async () => {
				await this.handleVerifiedWorkerExit(ctx, item, hubClient);
			},
			beforeWake: () => {
				if (
					!this.activeCtx ||
					!this.isActiveSession(this.activeCtx) ||
					!this.findTrackedByWorkerId(this.activeCtx, item.workerId)
				) {
					throw new Error("Worker is no longer active on the current branch");
				}
			},
		};
	}

	private ensureSubscription(
		ctx: ExtensionContext,
		target: HubTarget,
	): HubBackendClient {
		const key = hubTargetKey(target);
		const existing = this.subscriptions.get(key);
		if (existing) return existing.client;
		const client = createHubBackendClient(target);
		const sessionId = ctx.sessionManager.getSessionId();
		const seen = seenHubEventSeqs(ctx, key);
		let maxSeen = 0;
		for (const seq of seen) if (seq > maxSeen) maxSeen = seq;
		const sub = client.subscribe({
			...(maxSeen > 0 ? { afterSeq: maxSeen } : {}),
			controllerSessionId: sessionId,
			onReady: () => {
				void this.reconcileHubState(key, client).catch(() => undefined);
			},
			onEvent: (event) => {
				this.handleIncomingEvent(key, event);
			},
			onBoardInvalidation: (info) => {
				this.emitBoardInvalidation();
				void this.wakeAdapter
					.handleHubEvent({
						kind: "board_invalidation",
						...(info.board_id ? { board_id: info.board_id } : {}),
					})
					.catch(() => undefined);
			},
			onResync: () => {
				void this.reconcileHubState(key, client).catch(() => undefined);
			},
		});
		this.subscriptions.set(key, { client, sub });
		return client;
	}

	syncBranchWorkers(ctx: ExtensionContext): void {
		if (!this.isActiveSession(ctx)) return;
		this.activeCtx = ctx;
		const tracked = this.listBranchAssignments(ctx);
		const neededKeys = new Set<string>();
		const activeIds = new Set<string>();

		if (this.board.serverEnabled(ctx)) {
			const conn = this.board.serverConnection(ctx);
			if (conn?.url) {
				const url = safeNormalizeUrl(conn.url);
				const token = this.resolveTokenForUrl(ctx, url);
				const target: HubTarget = {
					mode: "http",
					url,
					...(token ? { token } : {}),
					...(conn.boardId ? { boardId: conn.boardId } : {}),
				};
				neededKeys.add(hubTargetKey(target));
				this.ensureSubscription(ctx, target);
			}
		}

		for (const item of tracked) {
			const target = this.resolveTargetForAssignment(ctx, item.assignment);
			const key = hubTargetKey(target);
			neededKeys.add(key);
			const client = this.ensureSubscription(ctx, target);
			activeIds.add(item.workerId);
			const wakeTarget = this.buildWakeTarget(ctx, item, client);
			if (wakeTarget) {
				this.trackedWorkerIds.add(item.workerId);
				this.wakeAdapter.track(
					item.workerId,
					wakeTarget,
					item.assignment.boardId ??
						(target.mode === "http" ? target.boardId : undefined),
				);
			}
		}

		for (const [key, entry] of this.subscriptions) {
			if (!neededKeys.has(key)) {
				entry.sub.close();
				this.subscriptions.delete(key);
			}
		}
		for (const workerId of [...this.trackedWorkerIds]) {
			if (!activeIds.has(workerId)) {
				this.trackedWorkerIds.delete(workerId);
				this.wakeAdapter.untrack(workerId);
			}
		}
		this.refreshExitWatchers(ctx, tracked);
		this.emitChange();
	}

	private markEventProcessed(hubKey: string, seq: number): boolean {
		let set = this.processedSeqs.get(hubKey);
		if (!set) {
			set = new Set<number>();
			this.processedSeqs.set(hubKey, set);
		}
		if (set.has(seq)) return false;
		set.add(seq);
		return true;
	}

	private handleIncomingEvent(hubKey: string, event: HubEventRecord): void {
		const ctx = this.activeCtx;
		if (!ctx || !this.isActiveSession(ctx)) return;
		if (event.kind === "worker_bound" && event.worker_id) {
			const ref = event.payload["board_session_ref"];
			if (typeof ref === "string" && ref) {
				this.workerSessionRefs.set(event.worker_id, ref);
				this.emitChange();
			}
			return;
		}
		if (
			event.kind === "worker_inbox_enqueued" ||
			event.kind === "task_created"
		) {
			if (event.worker_id && this.callerOwnsWake.has(event.worker_id)) return;
			void this.wakeAdapter
				.handleHubEvent({
					kind: event.kind,
					...(event.worker_id ? { worker_id: event.worker_id } : {}),
					...(event.board_id ? { board_id: event.board_id } : {}),
					payload: event.payload,
				})
				.catch(() => undefined);
			return;
		}
		if (event.kind === "worker_stopped") {
			void this.wakeAdapter
				.handleHubEvent({
					kind: "worker_stopped",
					...(event.worker_id ? { worker_id: event.worker_id } : {}),
					...(event.board_id ? { board_id: event.board_id } : {}),
					payload: event.payload,
				})
				.catch(() => undefined);
			this.deliverWorkerStopped(ctx, hubKey, event);
			return;
		}
		if (event.kind === "task_settled") {
			this.deliverTaskSettled(ctx, hubKey, event);
			return;
		}
		if (event.kind === "worker_exited" && event.worker_id) {
			if (!this.markEventProcessed(hubKey, event.seq)) return;
			this.trackedWorkerIds.delete(event.worker_id);
			this.wakeAdapter.untrack(event.worker_id);
			this.refreshExitWatchers(ctx, this.listBranchAssignments(ctx));
			this.emitChange();
		}
	}

	private flushDeferredEvents(): void {
		if (!this.deferredEvents.length || !this.activeCtx) return;
		const ctx = this.activeCtx;
		if (!this.isActiveSession(ctx)) return;
		const queued = this.deferredEvents.splice(0, this.deferredEvents.length);
		for (const { hubKey, event } of queued) {
			if (event.kind === "worker_stopped") {
				this.deliverWorkerStopped(ctx, hubKey, event);
			} else if (event.kind === "task_settled") {
				this.deliverTaskSettled(ctx, hubKey, event);
			}
		}
	}

	private deliverWorkerStopped(
		ctx: ExtensionContext,
		hubKey: string,
		event: HubEventRecord,
	): void {
		if (!event.worker_id) return;
		if (seenHubEventSeqs(ctx, hubKey).has(event.seq)) return;
		const item = this.findTrackedByWorkerId(ctx, event.worker_id);
		if (!item) return;
		const replyRaw = event.payload["reply"];
		const reply = typeof replyRaw === "string" ? replyRaw : null;
		const content = formatStopTurnContent(
			item.assignment,
			item.terminal,
			reply,
		);
		const watched =
			item.assignment.watched !== false && event.payload["watch"] !== false;
		if (!watched) {
			if (!this.markEventProcessed(hubKey, event.seq)) return;
			this.pi.appendEntry(SUPPRESSED_TYPE, {
				hubEventSeq: event.seq,
				hubKey,
				target: item.terminal,
				workerId: item.workerId,
				content,
			});
			return;
		}
		if (!ctx.isIdle() && !this.running) {
			this.deferredEvents.push({ hubKey, event });
			return;
		}
		if (!this.markEventProcessed(hubKey, event.seq)) return;
		sendPolicyMessage(
			this.pi,
			{
				customType: TURN_TYPE,
				display: true,
				details: {
					hubEventSeq: event.seq,
					hubKey,
					workerId: item.workerId,
					target: item.terminal,
				},
				content,
			},
			{ deliverAs: "steer", triggerTurn: true },
		);
	}

	private deliverTaskSettled(
		ctx: ExtensionContext,
		hubKey: string,
		event: HubEventRecord,
	): void {
		const workerId = event.worker_id;
		const taskId = event.payload["task_id"];
		const status = event.payload["status"];
		const summary = event.payload["summary"];
		if (
			!workerId ||
			typeof taskId !== "string" ||
			(status !== "done" && status !== "blocked" && status !== "exited")
		)
			return;
		const item = this.findTrackedByWorkerId(ctx, workerId);
		if (!item) return;
		const currentTask = externalTasks(ctx, item.backend, item.hostId).get(
			workerId,
		);
		const matchesActiveBranchTask =
			currentTask?.taskId === taskId && currentTask.state === "active";
		const matchesInFlightTask = this.inFlightTaskIds.get(workerId) === taskId;
		if (!matchesActiveBranchTask && !matchesInFlightTask) return;
		if (event.seq > 0 && seenHubEventSeqs(ctx, hubKey).has(event.seq)) return;
		const hasWaiter = this.waiters.get(workerId)?.taskId === taskId;
		if (!hasWaiter && !ctx.isIdle() && !this.running) {
			this.deferredEvents.push({ hubKey, event });
			return;
		}
		if (event.seq > 0 && !this.markEventProcessed(hubKey, event.seq)) return;
		const message = typeof summary === "string" ? summary : undefined;
		appendExternalTaskEvent(this.pi, ctx, item.backend, item.hostId, workerId, {
			taskId,
			state: status,
			...(message !== undefined ? { summary: message } : {}),
			...(event.seq > 0 ? { hubEventSeq: event.seq, hubKey } : {}),
		});
		this.settleTaskWaiterOrReport(
			workerId,
			{
				taskId,
				target: item.terminal,
				machine: item.machineArg,
				name: item.assignment.name,
				harness: item.assignment.harness,
				status,
				...(message !== undefined ? { message } : {}),
			},
			event.seq > 0 ? { hubEventSeq: event.seq, hubKey } : undefined,
		);
		this.refreshExitWatchers(ctx, this.listBranchAssignments(ctx));
		this.emitChange();
	}

	private settleTaskWaiterOrReport(
		workerId: string,
		settlement: ExternalTaskSettlement,
		eventMeta?: { hubEventSeq: number; hubKey: string },
	): void {
		const waiter = this.waiters.get(workerId);
		if (waiter && waiter.taskId === settlement.taskId) {
			this.waiters.delete(workerId);
			waiter.cleanup();
			waiter.resolve({ kind: "settled", settlement });
			return;
		}
		sendPolicyMessage(
			this.pi,
			{
				customType: TASK_RESULT_TYPE,
				display: true,
				details: {
					taskId: settlement.taskId,
					target: settlement.target,
					status: settlement.status,
					workerId,
					...(eventMeta ?? {}),
				},
				content: formatTaskResult(settlement),
			},
			{ deliverAs: "steer", triggerTurn: true },
		);
	}

	private async reconcileHubState(
		hubKey: string,
		client: HubBackendClient,
	): Promise<void> {
		const ctx = this.activeCtx;
		if (!ctx || !this.isActiveSession(ctx)) return;
		const sessionId = ctx.sessionManager.getSessionId();
		const tracked = this.listBranchAssignments(ctx).filter(
			(item) =>
				hubTargetKey(this.resolveTargetForAssignment(ctx, item.assignment)) ===
				hubKey,
		);
		if (!tracked.length) return;
		const listed = await client.listWorkers({
			controller_session_id: sessionId,
			state: "all",
		});
		if (!this.isActiveSession(ctx)) return;
		const byId = new Map<string, HubWorkerRecord>(
			listed.workers.map((worker) => [worker.worker_id, worker]),
		);
		const seen = seenHubEventSeqs(ctx, hubKey);
		for (const item of tracked) {
			const worker = byId.get(item.workerId);
			if (!worker) continue;
			if (this.pendingExitWorkerIds.has(item.workerId)) {
				this.pendingExitWorkerIds.delete(item.workerId);
				await this.handleVerifiedWorkerExit(ctx, item, client);
				if (!this.isActiveSession(ctx)) return;
				continue;
			}
			if (worker.board_session_ref) {
				this.workerSessionRefs.set(worker.worker_id, worker.board_session_ref);
			}
			if (worker.latest_reply_seq > 0 && !seen.has(worker.latest_reply_seq)) {
				this.deliverWorkerStopped(ctx, hubKey, {
					seq: worker.latest_reply_seq,
					kind: "worker_stopped",
					worker_id: worker.worker_id,
					controller_session_id: sessionId,
					...(worker.board_id ? { board_id: worker.board_id } : {}),
					payload: {
						worker_id: worker.worker_id,
						name: worker.name,
						harness: worker.harness,
						terminal_id: worker.terminal_id,
						watch: worker.latest_reply_watched,
						reply: worker.latest_reply ?? null,
					},
					created_at: worker.updated_at,
				});
			}
			const branchTask = externalTasks(ctx, item.backend, item.hostId).get(
				item.workerId,
			);
			if (
				branchTask?.state === "active" &&
				(!worker.active_task ||
					worker.active_task.task_id !== branchTask.taskId)
			) {
				let taskView: Awaited<ReturnType<HubBackendClient["getTask"]>>;
				let lookupFailed = false;
				try {
					taskView = await client.getTask(branchTask.taskId, sessionId);
				} catch {
					lookupFailed = true;
				}
				if (!this.isActiveSession(ctx)) return;
				if (!lookupFailed) {
					if (taskView && taskView.state !== "active") {
						this.deliverTaskSettled(ctx, hubKey, {
							seq: taskView.settled_seq ?? 0,
							kind: "task_settled",
							worker_id: item.workerId,
							controller_session_id: sessionId,
							payload: {
								worker_id: item.workerId,
								task_id: taskView.task_id,
								status: taskView.state,
								...(taskView.summary !== undefined
									? { summary: taskView.summary }
									: {}),
							},
							created_at: taskView.settled_at ?? worker.updated_at,
						});
					} else if (!taskView && worker.state === "exited") {
						this.deliverTaskSettled(ctx, hubKey, {
							seq: 0,
							kind: "task_settled",
							worker_id: item.workerId,
							controller_session_id: sessionId,
							payload: {
								worker_id: item.workerId,
								task_id: branchTask.taskId,
								status: "exited",
								summary: "Worker exited before completing task.",
							},
							created_at: worker.updated_at,
						});
					}
				}
			}
			if (
				worker.state === "active" &&
				(worker.pending_inbox_count > 0 || worker.pending_board_count > 0)
			) {
				const wakeTarget = this.buildWakeTarget(ctx, item, client);
				if (wakeTarget) {
					void this.wakeAdapter
						.wake(wakeTarget, undefined, { scheduleCooldownRetry: true })
						.catch(() => undefined);
				}
			}
		}
		this.emitChange();
	}

	private async handleVerifiedWorkerExit(
		ctx: ExtensionContext,
		item: TrackedBranchAssignment,
		hubClient: HubBackendClient,
	): Promise<void> {
		if (!this.isActiveSession(ctx)) return;
		const sessionId = ctx.sessionManager.getSessionId();
		try {
			const exitRes = await hubClient.markWorkerExited({
				worker_id: item.workerId,
				controller_session_id: sessionId,
				reason: "Worker exited before completing task.",
			});
			if (!this.isActiveSession(ctx)) return;
			this.trackedWorkerIds.delete(item.workerId);
			this.wakeAdapter.untrack(item.workerId);
			if (exitRes.settled_task) {
				this.deliverTaskSettled(ctx, hubClient.key, {
					seq: exitRes.settled_task.settled_seq ?? exitRes.event_seq,
					kind: "task_settled",
					worker_id: item.workerId,
					controller_session_id: sessionId,
					payload: {
						worker_id: item.workerId,
						task_id: exitRes.settled_task.task_id,
						status: "exited",
						summary:
							exitRes.settled_task.summary ??
							"Worker exited before completing task.",
					},
					created_at: exitRes.worker.updated_at,
				});
				return;
			}
			const branchTask = externalTasks(ctx, item.backend, item.hostId).get(
				item.workerId,
			);
			if (branchTask?.state === "active") {
				let taskView: Awaited<ReturnType<HubBackendClient["getTask"]>>;
				try {
					taskView = await hubClient.getTask(branchTask.taskId, sessionId);
				} catch {
					// Transient Hub error: defer to reconnect reconciliation so a
					// completed task is never overwritten with exited.
					this.pendingExitWorkerIds.add(item.workerId);
					return;
				}
				if (!this.isActiveSession(ctx)) return;
				const settledState =
					taskView && taskView.state !== "active" ? taskView.state : "exited";
				this.deliverTaskSettled(ctx, hubClient.key, {
					seq: taskView?.settled_seq ?? 0,
					kind: "task_settled",
					worker_id: item.workerId,
					controller_session_id: sessionId,
					payload: {
						worker_id: item.workerId,
						task_id: branchTask.taskId,
						status: settledState,
						summary:
							taskView?.summary ?? "Worker exited before completing task.",
					},
					created_at: exitRes.worker.updated_at,
				});
			}
		} catch {
			if (!this.isActiveSession(ctx)) return;
			// Hub unreachable during verified exit: stop waking the dead terminal
			// and defer authoritative task settlement until reconnect.
			this.trackedWorkerIds.delete(item.workerId);
			this.wakeAdapter.untrack(item.workerId);
			this.pendingExitWorkerIds.add(item.workerId);
		}
	}

	private refreshExitWatchers(
		_ctx: ExtensionContext,
		tracked: TrackedBranchAssignment[],
	): void {
		const activeByMachine = new Map<string, TrackedBranchAssignment[]>();
		for (const item of tracked) {
			if (
				item.assignment.task?.state === "active" &&
				isPositiveSafeInt(item.assignment.pid)
			) {
				const list = activeByMachine.get(item.machineArg) ?? [];
				list.push(item);
				activeByMachine.set(item.machineArg, list);
			}
		}
		for (const [machineArg, entry] of this.exitWatchers) {
			if (!activeByMachine.has(machineArg)) {
				entry.monitor.stop();
				this.exitWatchers.delete(machineArg);
			}
		}
		for (const [machineArg, items] of activeByMachine) {
			let connected: ConnectedMachine;
			try {
				connected = this.fleet.connected(machineArg);
			} catch {
				continue;
			}
			const existing = this.exitWatchers.get(machineArg);
			if (existing && existing.client === connected.client) {
				void existing.monitor.refresh().catch(() => undefined);
				continue;
			}
			existing?.monitor.stop();
			const hostId = items[0]!.hostId;
			const monitor = new MonitorEvents({
				client: connected.client,
				exitOnly: true,
				targets: () =>
					this.activeCtx && this.isActiveSession(this.activeCtx)
						? this.listBranchAssignments(this.activeCtx)
								.filter(
									(entry) =>
										entry.machineArg === machineArg &&
										entry.assignment.task?.state === "active" &&
										isPositiveSafeInt(entry.assignment.pid),
								)
								.map((entry) => entry.terminal)
						: [],
				onChange: () => {
					void this.checkActiveExits().catch(() => undefined);
				},
				reconcile: () => this.checkActiveExits(),
				onWarning: (issue) =>
					this.activeCtx?.ui.notify(
						"External worker task monitoring: " + issue.message,
						"warning",
					),
				onRecovered: () => {},
			});
			this.exitWatchers.set(machineArg, {
				client: connected.client,
				machineArg,
				hostId,
				monitor,
			});
			void monitor.start().catch(() => undefined);
		}
	}

	private async runExitCheckPass(): Promise<void> {
		const ctx = this.activeCtx;
		if (!ctx || !this.isActiveSession(ctx)) return;
		const active = this.listBranchAssignments(ctx).filter(
			(item) =>
				item.assignment.task?.state === "active" &&
				isPositiveSafeInt(item.assignment.pid),
		);
		await Promise.all(
			active.map(async (item) => {
				let connected: ConnectedMachine;
				try {
					connected = this.fleet.connected(item.machineArg);
				} catch {
					return;
				}
				const state = await checkProcessState(
					connected.client,
					item.terminal,
					{
						pid: item.assignment.pid!,
						...(item.assignment.createdMs !== undefined
							? { createdMs: item.assignment.createdMs }
							: {}),
					},
					undefined,
					item.hostId,
				);
				// Only settle on verified exit, never on transport failure or unknown state.
				if (state !== "exited") return;
				if (!this.isActiveSession(ctx)) return;
				const target = this.resolveTargetForAssignment(ctx, item.assignment);
				await this.handleVerifiedWorkerExit(ctx, item, this.getClient(target));
			}),
		);
	}

	private async checkActiveExits(): Promise<void> {
		const ctx = this.activeCtx;
		if (!ctx || !this.isActiveSession(ctx)) return;
		this.exitCheckDirty = true;
		while (this.exitCheckDirty && this.isActiveSession(ctx)) {
			if (this.exitCheckTask) {
				await this.exitCheckTask;
				continue;
			}
			this.exitCheckDirty = false;
			const pass = this.runExitCheckPass();
			this.exitCheckTask = pass;
			try {
				await pass;
			} finally {
				if (this.exitCheckTask === pass) this.exitCheckTask = undefined;
			}
		}
	}

	async registerSpawnedWorker(
		ctx: ExtensionContext,
		params: {
			hubTarget: HubTarget;
			workerId: string;
			hostId: string;
			backend: ExternalBackend;
			terminalId: string;
			identity: ExternalProcessIdentity;
			harness: ExternalHarness;
			harnessSessionId?: string;
			name: string;
			boardId?: string;
			boardThreadId?: string;
		},
		signal?: AbortSignal,
	): Promise<RegisterHubWorkerResult> {
		const client = this.ensureSubscription(ctx, params.hubTarget);
		const registered = await client.registerWorker(
			{
				worker_id: params.workerId,
				host_id: params.hostId,
				backend: params.backend,
				terminal_id: params.terminalId,
				pid: params.identity.pid,
				...(params.identity.createdMs !== undefined
					? { created_ms: params.identity.createdMs }
					: {}),
				harness: params.harness,
				...(params.harnessSessionId
					? { harness_session_id: params.harnessSessionId }
					: {}),
				controller_session_id: ctx.sessionManager.getSessionId(),
				controller_host_id: this.fleet.localMachine(),
				name: params.name,
				...(params.boardId ? { board_id: params.boardId } : {}),
				...(params.boardThreadId
					? { board_thread_id: params.boardThreadId }
					: {}),
				watch: true,
			},
			signal,
		);
		if (registered.worker.board_session_ref) {
			this.workerSessionRefs.set(
				registered.worker.worker_id,
				registered.worker.board_session_ref,
			);
		}
		this.syncBranchWorkers(ctx);
		return registered;
	}

	async markWorkerExited(
		controllerSessionId: string,
		hubTarget: HubTarget,
		workerId: string,
		reason: string,
		signal?: AbortSignal,
	): Promise<void> {
		const client = this.getClient(hubTarget);
		await client.markWorkerExited(
			{
				worker_id: workerId,
				controller_session_id: controllerSessionId,
				reason,
			},
			signal,
		);
		this.trackedWorkerIds.delete(workerId);
		this.wakeAdapter.untrack(workerId);
	}

	async sendMessage(
		ctx: ExtensionContext,
		runtime: ConnectedMachine,
		target: string,
		assignment: ExternalAssignment,
		message: string,
		signal: AbortSignal,
	): Promise<"wake_sent" | "queued"> {
		if (!assignment.direct || !assignment.workerId)
			throw new Error("Worker is not Hub-connected.");
		const workerId = assignment.workerId;
		const parentSessionId = ctx.sessionManager.getSessionId();
		const hostId =
			runtime.machine === "local" ? this.fleet.localMachine() : runtime.machine;
		const backend: ExternalBackend = runtime.client.kind;
		const live = await verifyExternalProcessIdentity(
			runtime.client,
			hostId,
			target,
			assignment,
			signal,
		);
		if (!live)
			throw new Error(
				"External worker " +
					target +
					" is not live or failed identity verification",
			);
		if (
			ctx.sessionManager.getSessionId() !== parentSessionId ||
			!sameTrackedAssignment(
				{ terminal: target, assignment },
				externalAssignments(ctx, backend, hostId, runtime.local).get(target),
			)
		)
			throw new Error("Parent session branch changed; retry after it settles");
		const hubTarget = this.resolveTargetForAssignment(ctx, assignment);
		const client = this.ensureSubscription(ctx, hubTarget);
		this.acquireCallerWake(workerId);
		try {
			await client.enqueueInbox(
				{
					worker_id: workerId,
					kind: "message",
					sender: { from: "/" + parentSessionId },
					body: message,
					controller_session_id: parentSessionId,
				},
				signal,
			);
			const wakeTarget = this.buildWakeTarget(
				ctx,
				{
					machineArg: runtime.machine,
					hostId,
					backend,
					terminal: target,
					assignment,
					workerId,
				},
				client,
			);
			if (!wakeTarget) return "queued";
			try {
				const outcome = await this.wakeAdapter.wake(wakeTarget, signal, {
					scheduleCooldownRetry: true,
				});
				return outcome.status === "wake_sent" ? "wake_sent" : "queued";
			} catch (error) {
				throw new Error(
					"Message queued in Hub; wake unconfirmed. Inspect the worker before retrying.",
					{ cause: error },
				);
			}
		} finally {
			this.releaseCallerWake(workerId);
		}
	}

	async sendTask(
		ctx: ExtensionContext,
		runtime: ConnectedMachine,
		target: string,
		assignment: ExternalAssignment,
		taskText: string,
		wait: boolean,
		signal: AbortSignal,
		timeoutMs = DEFAULT_EXTERNAL_WAIT_TIMEOUT_MS,
	): Promise<Record<string, unknown>> {
		if (!assignment.direct || !assignment.workerId)
			throw new Error(
				"Tasks require a Hub-connected external worker with explicit completion support.",
			);
		if (!isPositiveSafeInt(assignment.pid))
			throw new Error(
				"External worker lacks persisted launch identity; send message instead.",
			);
		const workerId = assignment.workerId;
		const hostId =
			runtime.machine === "local" ? this.fleet.localMachine() : runtime.machine;
		const backend: ExternalBackend = runtime.client.kind;
		const parentSessionId = ctx.sessionManager.getSessionId();
		if (this.activeSubmissions.has(workerId))
			throw new Error("A task is already being dispatched to this worker");
		if (externalTasks(ctx, backend, hostId).get(workerId)?.state === "active")
			throw new Error(
				"Worker already has an active task; wait for completion or send a message update instead",
			);
		if (wait && this.waiters.has(workerId))
			throw new Error("Worker already has an active waiter");

		this.activeSubmissions.add(workerId);
		const taskId = crypto.randomUUID();
		const caller = { terminal: target, assignment };
		try {
			const live = await verifyExternalProcessIdentity(
				runtime.client,
				hostId,
				target,
				assignment,
				signal,
			);
			if (!live)
				throw new Error(
					"External worker " +
						target +
						" is not live or failed identity verification",
				);
			if (
				ctx.sessionManager.getSessionId() !== parentSessionId ||
				!sameTrackedAssignment(
					caller,
					externalAssignments(ctx, backend, hostId, runtime.local).get(target),
				)
			)
				throw new Error(
					"Parent session branch changed; retry after it settles",
				);
			if (externalTasks(ctx, backend, hostId).get(workerId)?.state === "active")
				throw new Error(
					"Worker already has an active task; wait for completion or send a message update instead",
				);

			const hubTarget = this.resolveTargetForAssignment(ctx, assignment);
			const client = this.ensureSubscription(ctx, hubTarget);

			let settlementPromise: Promise<ExternalWaitOutcome> | undefined;
			let earlyRejection: unknown;
			let rejectedEarly = false;
			const releaseWaiter = () => {
				const existing = this.waiters.get(workerId);
				if (existing && existing.taskId === taskId) {
					this.waiters.delete(workerId);
					existing.cleanup();
				}
			};
			if (wait) {
				settlementPromise = new Promise<ExternalWaitOutcome>(
					(resolve, reject) => {
						const detach = (
							outcome: { kind: "timeout" } | { kind: "error"; error: Error },
						) => {
							if (this.waiters.get(workerId)?.taskId !== taskId) return;
							this.waiters.delete(workerId);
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
												"Wait cancelled for task " +
													taskId +
													"; task remains active. Do not resend.",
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
						this.waiters.set(workerId, {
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

			const prompt = formatDelegatedTaskPrompt(
				assignment.harness,
				taskId,
				taskText,
			);
			this.inFlightTaskIds.set(workerId, taskId);
			this.acquireCallerWake(workerId);
			let delivery: "queued" | "wake_sent" = "queued";
			try {
				try {
					await client.createTask(
						{
							worker_id: workerId,
							task_id: taskId,
							prompt,
							sender: { from: "/" + parentSessionId, kind: "task" },
							controller_session_id: parentSessionId,
						},
						signal,
					);
				} catch (error) {
					releaseWaiter();
					const definitiveRejection =
						error instanceof HubHttpError &&
						error.status >= 400 &&
						error.status < 500;
					if (!definitiveRejection) {
						// Ambiguous transport/timeout/abort failure: the Hub may have committed
						// taskId. Retain branch supervision and reconcile asynchronously.
						if (
							ctx.sessionManager.getSessionId() === parentSessionId &&
							sameTrackedAssignment(
								caller,
								externalAssignments(ctx, backend, hostId, runtime.local).get(
									target,
								),
							) &&
							externalTasks(ctx, backend, hostId).get(workerId)?.taskId !==
								taskId
						) {
							appendExternalTaskEvent(this.pi, ctx, backend, hostId, workerId, {
								taskId,
								state: "active",
							});
							this.syncBranchWorkers(ctx);
							void this.reconcileHubState(client.key, client).catch(
								() => undefined,
							);
						}
					}
					throw rejectedEarly ? earlyRejection : error;
				}

				// Guard against fast settlement or branch switch during createTask.
				if (
					ctx.sessionManager.getSessionId() === parentSessionId &&
					sameTrackedAssignment(
						caller,
						externalAssignments(ctx, backend, hostId, runtime.local).get(
							target,
						),
					) &&
					externalTasks(ctx, backend, hostId).get(workerId)?.taskId !== taskId
				) {
					appendExternalTaskEvent(this.pi, ctx, backend, hostId, workerId, {
						taskId,
						state: "active",
					});
				}
				this.syncBranchWorkers(ctx);

				const wakeTarget = this.buildWakeTarget(
					ctx,
					{
						machineArg: runtime.machine,
						hostId,
						backend,
						terminal: target,
						assignment,
						workerId,
					},
					client,
				);
				if (
					wakeTarget &&
					externalTasks(ctx, backend, hostId).get(workerId)?.state ===
						"active" &&
					externalTasks(ctx, backend, hostId).get(workerId)?.taskId === taskId
				) {
					try {
						const outcome = await this.wakeAdapter.wake(wakeTarget, signal, {
							scheduleCooldownRetry: true,
						});
						delivery = outcome.status === "wake_sent" ? "wake_sent" : "queued";
					} catch (error) {
						releaseWaiter();
						throw new Error(
							"Task " +
								taskId +
								" queued in Hub; wake unconfirmed. Do not resend blindly. Inspect " +
								target +
								".",
							{ cause: error },
						);
					}
				}
			} finally {
				if (this.inFlightTaskIds.get(workerId) === taskId)
					this.inFlightTaskIds.delete(workerId);
				this.releaseCallerWake(workerId);
			}

			if (
				ctx.sessionManager.getSessionId() === parentSessionId &&
				externalTasks(ctx, backend, hostId).get(workerId)?.taskId === taskId &&
				externalTasks(ctx, backend, hostId).get(workerId)?.state === "active"
			) {
				appendExternalTaskEvent(this.pi, ctx, backend, hostId, workerId, {
					taskId,
					state: "active",
					delivery,
				});
			}

			if (!settlementPromise) {
				return {
					delegated: true,
					machine: runtime.machine,
					target,
					name: assignment.name,
					harness: assignment.harness,
					taskId,
					status: "working",
					delivery,
					next: "Completion requires explicit task_complete MCP tool or agent-comms task complete CLI call (Stop does NOT settle tasks). Watch remains independent.",
				};
			}

			const outcome = await settlementPromise;
			if (outcome.kind === "timeout") {
				return {
					delegated: true,
					machine: runtime.machine,
					target,
					name: assignment.name,
					harness: assignment.harness,
					taskId,
					status: "unconfirmed",
					next:
						"Timed out waiting for task " +
						taskId +
						" on " +
						target +
						"; wait detached and task remains active. Later completion reports asynchronously. Do not resend.",
				};
			}
			const { settlement } = outcome;
			return {
				delegated: true,
				machine: settlement.machine,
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
			this.activeSubmissions.delete(workerId);
		}
	}

	async setWatch(
		ctx: ExtensionContext,
		runtime: ConnectedMachine,
		assignment: ExternalAssignment,
		enabled: boolean,
		signal: AbortSignal,
	): Promise<void> {
		if (!assignment.direct || !assignment.workerId)
			throw new Error(
				"Watch is supported for Hub-connected external workers only.",
			);
		const hostId =
			runtime.machine === "local" ? this.fleet.localMachine() : runtime.machine;
		const hubTarget = this.resolveTargetForAssignment(ctx, assignment);
		const client = this.ensureSubscription(ctx, hubTarget);
		const updated = await client.setWorkerWatch(
			{
				worker_id: assignment.workerId,
				watch: enabled,
				controller_session_id: ctx.sessionManager.getSessionId(),
			},
			signal,
		);
		// Record any unseen pre-enable Stop reply as suppressed so re-enabling watch never replays it.
		if (
			enabled &&
			updated.worker.latest_reply_seq > 0 &&
			!seenHubEventSeqs(ctx, client.key).has(updated.worker.latest_reply_seq)
		) {
			this.markEventProcessed(client.key, updated.worker.latest_reply_seq);
			this.pi.appendEntry(SUPPRESSED_TYPE, {
				hubEventSeq: updated.worker.latest_reply_seq,
				hubKey: client.key,
				target: updated.worker.terminal_id,
				workerId: assignment.workerId,
				content: formatStopTurnContent(
					assignment,
					updated.worker.terminal_id,
					updated.worker.latest_reply ?? null,
				),
			});
		}
		setExternalWatch(
			this.pi,
			ctx,
			runtime.client.kind,
			hostId,
			assignment.workerId,
			enabled,
		);
	}

	async readLatest(
		ctx: ExtensionContext,
		assignment: ExternalAssignment,
		target: string,
		signal?: AbortSignal,
	): Promise<string | null> {
		if (!assignment.workerId) return null;
		const branchReply = latestBranchExternalTurn(ctx, assignment.workerId);
		try {
			const hubTarget = this.resolveTargetForAssignment(ctx, assignment);
			const client = this.getClient(hubTarget);
			const listed = await client.listWorkers(
				{ worker_id: assignment.workerId, state: "all" },
				signal,
			);
			const worker = listed.workers[0];
			if (worker?.latest_reply !== undefined) {
				return formatStopTurnContent(assignment, target, worker.latest_reply);
			}
		} catch {
			// Fall back to branch-recorded reply when Hub is offline.
		}
		return branchReply ?? null;
	}

	private createSwarmBridge(): ExternalSwarmBridge {
		return {
			status: (member) => {
				const ctx = this.activeCtx;
				if (!ctx || !member.workerId) return "unknown";
				const item = this.findTrackedByWorkerId(ctx, member.workerId);
				if (!item) return "unknown";
				const state = item.assignment.task?.state;
				if (state === "active") return "working";
				if (state === "blocked") return "blocked";
				if (state === "done") return "done";
				return "unknown" as AgentStatus;
			},
			sessionRef: (workerId) => this.workerSessionRefs.get(workerId),
			onChange: (listener) => {
				this.changeListeners.add(listener);
				return () => {
					this.changeListeners.delete(listener);
				};
			},
			onBoardInvalidation: (listener) => {
				this.boardInvalidationListeners.add(listener);
				return () => {
					this.boardInvalidationListeners.delete(listener);
				};
			},
			ensureSynced: (ctx) => {
				this.syncBranchWorkers(ctx);
			},
			readBoardThread: async (ctx, threadId, cursor) => {
				if (!this.board.serverEnabled(ctx)) return undefined;
				const conn = this.board.serverConnection(ctx);
				if (!conn?.url) return undefined;
				const url = safeNormalizeUrl(conn.url);
				const token = this.resolveTokenForUrl(ctx, url);
				const client = this.getClient({
					mode: "http",
					url,
					...(token ? { token } : {}),
					...(conn.boardId ? { boardId: conn.boardId } : {}),
				});
				return client.readBoardThread?.(
					threadId,
					cursor,
					AbortSignal.timeout(10_000),
				);
			},
			readLatest: async (member) => {
				const ctx = this.activeCtx;
				if (!ctx || !member.workerId) return undefined;
				const item = this.findTrackedByWorkerId(ctx, member.workerId);
				if (!item) return undefined;
				return (
					(await this.readLatest(ctx, item.assignment, item.terminal)) ??
					undefined
				);
			},
			sendMessage: async (member, text) => {
				const ctx = this.activeCtx;
				if (!ctx || !member.workerId)
					throw new Error("External worker is not Hub-connected.");
				const item = this.findTrackedByWorkerId(ctx, member.workerId);
				if (!item)
					throw new Error(
						"External worker is no longer active on this session branch.",
					);
				const runtime = this.fleet.connected(item.machineArg);
				await this.sendMessage(
					ctx,
					runtime,
					item.terminal,
					item.assignment,
					text,
					AbortSignal.timeout(15_000),
				);
			},
			verifyLive: async (member) => {
				const ctx = this.activeCtx;
				if (!ctx || !member.workerId)
					throw new Error("External worker is no longer active.");
				const item = this.findTrackedByWorkerId(ctx, member.workerId);
				if (!item)
					throw new Error(
						"External worker is no longer active on this session branch.",
					);
				const runtime = this.fleet.connected(item.machineArg);
				const live = await verifyExternalProcessIdentity(
					runtime.client,
					item.hostId,
					item.terminal,
					item.assignment,
				);
				if (!live)
					throw new Error(
						"The original external worker is no longer live at this terminal.",
					);
			},
		};
	}
}

export function createExternalHubController(
	pi: ExtensionAPI,
	fleet: AgentFleet,
	board: AgentBoard,
): ExternalHubController {
	return new ExternalHubController(pi, fleet, board);
}
