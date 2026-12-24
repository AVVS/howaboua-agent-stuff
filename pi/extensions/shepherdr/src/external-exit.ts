import type { ExternalProcessIdentity } from "./agy-board.js";
import { object } from "./core/protocol.js";
import { type BackendConnection, isRexConnection } from "./rex/backend.js";
import {
	rexApiCall,
	rexBlockCall,
	RexError,
	rexSessionListBlocks,
} from "./rex/cli.js";

export type ExternalProcessState = "live" | "exited" | "unknown";

export type ExternalProcessProbe =
	| { status: "live"; identity: ExternalProcessIdentity }
	| { status: "exited" }
	| { status: "unknown"; error?: unknown };

const CORE_ENDED_REASONS = new Set([
	"holder_lost",
	"stopped_by_restart",
	"server_stop",
	"host_shutdown",
	"signaled",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRexNotFound(error: unknown): boolean {
	return (
		error instanceof RexError &&
		(error.kind === "not_found" || error.kind === "session_not_found")
	);
}

async function resolveRexSession(
	target: string,
	signal?: AbortSignal,
): Promise<
	| { status: "resolved"; sessionId: string }
	| { status: "exited" }
	| { status: "unknown"; error?: unknown }
> {
	let result: Record<string, unknown>;
	try {
		result = await rexApiCall(
			"target.resolve",
			{ kinds: ["session"], queries: [target] },
			{ timeoutMs: 5_000, ...(signal ? { signal } : {}) },
		);
	} catch (error) {
		if (signal?.aborted) throw signal.reason;
		return { status: "unknown", error };
	}
	const results = result["results"];
	if (!Array.isArray(results) || results.length !== 1)
		return { status: "unknown" };
	const first = results[0];
	if (!isPlainObject(first)) return { status: "unknown" };
	if (first["status"] === "not_found") return { status: "exited" };
	if (first["status"] !== "resolved") return { status: "unknown" };
	const resolved = first["target"];
	if (!isPlainObject(resolved)) return { status: "unknown" };
	const sessionId = resolved["session_id"];
	if (typeof sessionId !== "string" || !sessionId) return { status: "unknown" };
	return { status: "resolved", sessionId };
}

function interpretRexProcess(
	processInfo: Record<string, unknown>,
): ExternalProcessProbe {
	if (!("child" in processInfo) && !("last_exit" in processInfo))
		return { status: "unknown" };
	const child = processInfo["child"];
	const hasExit = processInfo["last_exit"] != null;
	if (child === null || child === undefined)
		return { status: hasExit ? "exited" : "unknown" };
	if (!isPlainObject(child) || hasExit) return { status: "unknown" };
	const pid = child["pid"];
	if (!isPositiveSafeInt(pid)) return { status: "unknown" };
	return { status: "live", identity: { pid } };
}

async function probeRexProcess(
	target: string,
	signal?: AbortSignal,
	hostId?: string,
): Promise<ExternalProcessProbe> {
	const initial = await resolveRexSession(target, signal);
	if (initial.status !== "resolved") return initial;
	let sessionId = initial.sessionId;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const [processInfo, blocks] = await Promise.all([
				rexBlockCall(sessionId, target, "process", undefined, {
					timeoutMs: 5_000,
					...(signal ? { signal } : {}),
				}),
				hostId ? rexSessionListBlocks(sessionId, signal) : undefined,
			]);
			if (blocks) {
				const block = blocks.find((entry) => entry.block_id === target);
				if (!block || (block.host_id && block.host_id !== hostId))
					return { status: "unknown" };
			}
			return interpretRexProcess(processInfo);
		} catch (error) {
			if (signal?.aborted) throw signal.reason;
			if (!isRexNotFound(error) || attempt > 0)
				return { status: "unknown", error };
			// Stale session is not proof of exit after a block move; re-resolve the target.
			const retry = await resolveRexSession(target, signal);
			if (retry.status === "exited") return { status: "exited" };
			if (retry.status !== "resolved" || retry.sessionId === sessionId)
				return retry.status === "unknown"
					? retry
					: { status: "unknown", error };
			sessionId = retry.sessionId;
		}
	}
	return { status: "unknown" };
}

export async function probeExternalProcess(
	client: BackendConnection,
	target: string,
	signal?: AbortSignal,
	hostId?: string,
): Promise<ExternalProcessProbe> {
	if (!target) return { status: "unknown" };
	if (isRexConnection(client)) return probeRexProcess(target, signal, hostId);
	let raw: unknown;
	try {
		raw = await client.core.request(
			"terminal.get",
			{ terminal: target },
			{ ...(signal ? { signal } : {}) },
		);
	} catch (error) {
		if (signal?.aborted) throw signal.reason;
		return error instanceof Error &&
			"kind" in error &&
			error.kind === "not_found"
			? { status: "exited" }
			: { status: "unknown", error };
	}
	let terminal: Record<string, unknown>;
	try {
		terminal = object(raw);
	} catch (error) {
		return { status: "unknown", error };
	}
	if (terminal["address"] !== target) return { status: "unknown" };
	const state = terminal["state"];
	if (state === "finished") return { status: "exited" };
	if (state !== "live") return { status: "unknown" };
	const pid = terminal["pid"];
	if (
		pid === null &&
		typeof terminal["reason"] === "string" &&
		CORE_ENDED_REASONS.has(terminal["reason"])
	)
		return { status: "exited" };
	if (!isPositiveSafeInt(pid)) return { status: "unknown" };
	const createdMs = terminal["created_ms"];
	return {
		status: "live",
		identity: isNonNegativeSafeInt(createdMs) ? { pid, createdMs } : { pid },
	};
}

export async function checkExternalProcessState(
	client: BackendConnection,
	target: string,
	identity: ExternalProcessIdentity,
	signal?: AbortSignal,
): Promise<ExternalProcessState> {
	if (!target || !isPositiveSafeInt(identity.pid)) return "unknown";
	if (
		identity.createdMs !== undefined &&
		!isNonNegativeSafeInt(identity.createdMs)
	)
		return "unknown";
	const probed = await probeExternalProcess(client, target, signal);
	if (probed.status !== "live") return probed.status;
	if (probed.identity.pid !== identity.pid) return "exited";
	if (identity.createdMs !== undefined && !isRexConnection(client)) {
		if (probed.identity.createdMs === undefined) return "unknown";
		if (probed.identity.createdMs !== identity.createdMs) return "exited";
	}
	return "live";
}
