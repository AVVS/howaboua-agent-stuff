import { createReadStream, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
	BoardStore,
	boardSessionDelivery,
	type ClaimHubWorkerInboxResult,
	type HubInboxItem,
	type HubWorkerHarness,
	hubBoardSessionId,
	NON_CONTINUABLE_STOP_REASONS,
	NotesStore,
	resolveCommsArchiveEnv,
	resolveCommsClientConnection,
	SESSION_REF,
	type StopPeekHubWorkerResult,
	truncateHubReply,
} from "@howaboua/agent-comms-core";
import { RemoteCommsClient } from "./http-client.ts";

export type HookHost = "claude" | "codex" | "antigravity";

const POST_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODEX_SESSION_START_SOURCES = new Set([
	"startup",
	"resume",
	"fork",
	"clear",
	"compact",
]);
const MAX_HOOK_STDIN_BYTES = 2 * 1024 * 1024;

interface DeliveryPage {
	session_ref: string;
	announcement_pending: boolean;
	results: { message_id: string; thread_id: string }[];
	recent_notes?: string[];
	has_more: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function nonNegInt(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isNotice(
	value: unknown,
): value is { message_id: string; thread_id: string } {
	return (
		typeof value === "object" &&
		value !== null &&
		"message_id" in value &&
		typeof value.message_id === "string" &&
		POST_ID.test(value.message_id) &&
		"thread_id" in value &&
		typeof value.thread_id === "string" &&
		POST_ID.test(value.thread_id)
	);
}

function isDelivery(value: unknown): value is DeliveryPage {
	return (
		typeof value === "object" &&
		value !== null &&
		"session_ref" in value &&
		typeof value.session_ref === "string" &&
		SESSION_REF.test(value.session_ref) &&
		"announcement_pending" in value &&
		typeof value.announcement_pending === "boolean" &&
		"has_more" in value &&
		typeof value.has_more === "boolean" &&
		"results" in value &&
		Array.isArray(value.results) &&
		value.results.every(isNotice) &&
		(!("recent_notes" in value) ||
			value.recent_notes === undefined ||
			(Array.isArray(value.recent_notes) &&
				value.recent_notes.every((item) => typeof item === "string")))
	);
}

async function readHookInput(): Promise<unknown> {
	const chunks: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of process.stdin) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		bytes += buf.length;
		if (bytes > MAX_HOOK_STDIN_BYTES)
			throw new Error("Hook payload exceeds 2 MiB");
		chunks.push(buf);
	}
	const text = new TextDecoder("utf-8", { fatal: true }).decode(
		Buffer.concat(chunks, bytes),
	);
	return JSON.parse(text);
}

function optionalAgentId(event: Record<string, unknown>): string | undefined {
	const raw = event["agent_id"];
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string" || !raw) return "";
	return raw;
}

interface HookAction {
	host: HookHost;
	harness: HubWorkerHarness;
	hookEventName?: string;
	sessionId: string;
	rawSessionId: string;
	isSubagent?: boolean;
	deregister?: boolean;
	stop?: {
		transcriptPath?: string;
		terminationReason?: string;
		continuationActive?: boolean;
		lastAssistantMessage?: string;
	};
}

function parseClaudeHook(event: unknown): HookAction | undefined {
	if (
		typeof event !== "object" ||
		event === null ||
		!("hook_event_name" in event) ||
		!("session_id" in event) ||
		typeof event.session_id !== "string" ||
		!event.session_id
	)
		return undefined;
	const record = event as Record<string, unknown>;
	const hookEventName = record["hook_event_name"];
	if (
		hookEventName !== "SessionStart" &&
		hookEventName !== "SessionEnd" &&
		hookEventName !== "SubagentStart" &&
		hookEventName !== "SubagentStop" &&
		hookEventName !== "UserPromptSubmit" &&
		hookEventName !== "PostToolBatch" &&
		hookEventName !== "Stop"
	)
		return undefined;
	const agentId = optionalAgentId(record);
	if (agentId === "") return undefined;
	if (agentId !== undefined) {
		if (hookEventName === "SessionEnd" || hookEventName === "Stop")
			return undefined;
		return {
			host: "claude",
			harness: "claude",
			hookEventName,
			sessionId: JSON.stringify(["subagent", event.session_id, agentId]),
			rawSessionId: event.session_id,
			isSubagent: true,
			...(hookEventName === "SubagentStop" ? { deregister: true } : {}),
		};
	}
	if (
		hookEventName === "SubagentStart" ||
		hookEventName === "SubagentStop" ||
		hookEventName === "SessionEnd"
	)
		return undefined;
	return {
		host: "claude",
		harness: "claude",
		hookEventName,
		sessionId: hubBoardSessionId("claude", event.session_id),
		rawSessionId: event.session_id,
		...(hookEventName === "Stop"
			? {
					stop: {
						...(typeof record["last_assistant_message"] === "string"
							? { lastAssistantMessage: record["last_assistant_message"] }
							: {}),
						...(typeof record["stop_hook_active"] === "boolean"
							? { continuationActive: record["stop_hook_active"] }
							: {}),
					},
				}
			: {}),
	};
}

function parseCodexHook(event: unknown): HookAction | undefined {
	if (
		typeof event !== "object" ||
		event === null ||
		!("hook_event_name" in event) ||
		!("session_id" in event) ||
		typeof event.session_id !== "string" ||
		!event.session_id
	)
		return undefined;
	const record = event as Record<string, unknown>;
	const hookEventName = record["hook_event_name"];
	const rootId = event.session_id;
	if (hookEventName === "SessionStart") {
		if (
			"source" in record &&
			typeof record["source"] === "string" &&
			CODEX_SESSION_START_SOURCES.has(record["source"])
		)
			return {
				host: "codex",
				harness: "codex",
				hookEventName,
				sessionId: hubBoardSessionId("codex", rootId),
				rawSessionId: rootId,
			};
		return undefined;
	}
	const agentId = optionalAgentId(record);
	if (agentId === "") return undefined;
	if (hookEventName === "SubagentStart")
		return agentId
			? {
					host: "codex",
					harness: "codex",
					hookEventName,
					sessionId: JSON.stringify(["subagent", rootId, agentId]),
					rawSessionId: rootId,
					isSubagent: true,
				}
			: undefined;
	if (hookEventName === "SubagentStop")
		return agentId
			? {
					host: "codex",
					harness: "codex",
					hookEventName,
					sessionId: JSON.stringify(["subagent", rootId, agentId]),
					rawSessionId: rootId,
					isSubagent: true,
					deregister: true,
				}
			: undefined;
	if (hookEventName === "UserPromptSubmit" || hookEventName === "PostToolUse")
		return {
			host: "codex",
			harness: "codex",
			hookEventName,
			sessionId: agentId
				? JSON.stringify(["subagent", rootId, agentId])
				: hubBoardSessionId("codex", rootId),
			rawSessionId: rootId,
			...(agentId ? { isSubagent: true } : {}),
		};
	return undefined;
}

function parseAntigravityHook(event: unknown): HookAction | undefined {
	if (
		typeof event !== "object" ||
		event === null ||
		!("conversationId" in event) ||
		typeof event.conversationId !== "string" ||
		!event.conversationId
	)
		return undefined;
	const record = event as Record<string, unknown>;
	const hookEventName =
		typeof record["hookEventName"] === "string" && record["hookEventName"]
			? record["hookEventName"]
			: undefined;
	const conversationId = event.conversationId.toLowerCase();
	const rootConversationId =
		typeof record["rootConversationId"] === "string" &&
		record["rootConversationId"]
			? record["rootConversationId"].toLowerCase()
			: undefined;
	const isSubagent =
		rootConversationId !== undefined && rootConversationId !== conversationId;
	return {
		host: "antigravity",
		harness: "agy",
		...(hookEventName ? { hookEventName } : {}),
		sessionId: conversationId,
		rawSessionId: conversationId,
		...(isSubagent ? { isSubagent: true } : {}),
		...(hookEventName === "Stop"
			? {
					stop: {
						...(nonEmptyString(record["transcriptPath"])
							? { transcriptPath: record["transcriptPath"] }
							: {}),
						...(nonEmptyString(record["terminationReason"])
							? { terminationReason: record["terminationReason"] }
							: {}),
						...(typeof record["continuationActive"] === "boolean"
							? { continuationActive: record["continuationActive"] }
							: {}),
					},
				}
			: {}),
	};
}

function isFinalPlannerStep(step: unknown): step is Record<string, unknown> {
	return (
		isRecord(step) &&
		step["type"] === "PLANNER_RESPONSE" &&
		step["source"] === "MODEL" &&
		step["status"] === "DONE" &&
		!(Array.isArray(step["tool_calls"]) && step["tool_calls"].length > 0)
	);
}

function isTruncatedStep(step: Record<string, unknown>): boolean {
	const fields = step["truncated_fields"];
	if (fields === undefined) return false;
	return !Array.isArray(fields) || fields.includes("content");
}

async function forEachTranscriptStep(
	filePath: string,
	fn: (step: Record<string, unknown>) => void,
): Promise<void> {
	const lines = createInterface({
		input: createReadStream(filePath),
		crlfDelay: Infinity,
	});
	for await (const line of lines) {
		if (!line.trim()) continue;
		const parsed: unknown = JSON.parse(line);
		if (isRecord(parsed)) fn(parsed);
	}
}

async function extractAgyStopReply(
	stop: NonNullable<HookAction["stop"]>,
): Promise<string | undefined> {
	if (
		stop.terminationReason &&
		NON_CONTINUABLE_STOP_REASONS.has(stop.terminationReason)
	)
		return undefined;
	if (!stop.transcriptPath) return undefined;
	try {
		let candidate: Record<string, unknown> | undefined;
		await forEachTranscriptStep(stop.transcriptPath, (step) => {
			if (step["type"] === "USER_INPUT" || step["type"] === "ERROR_MESSAGE")
				candidate = undefined;
			else if (step["type"] === "PLANNER_RESPONSE")
				candidate = isFinalPlannerStep(step) ? step : undefined;
		});
		if (!candidate) return undefined;
		if (!isTruncatedStep(candidate) && typeof candidate["content"] === "string")
			return candidate["content"];
		if (
			basename(stop.transcriptPath) !== "transcript.jsonl" ||
			!nonNegInt(candidate["step_index"])
		)
			return undefined;
		let matched: Record<string, unknown> | undefined;
		let count = 0;
		let superseded = false;
		const stepIndex = candidate["step_index"];
		await forEachTranscriptStep(
			join(dirname(stop.transcriptPath), "transcript_full.jsonl"),
			(step) => {
				if (step["step_index"] === stepIndex) {
					count += 1;
					matched = step;
				} else if (
					nonNegInt(step["step_index"]) &&
					step["step_index"] > stepIndex &&
					(step["type"] === "USER_INPUT" ||
						step["type"] === "ERROR_MESSAGE" ||
						step["type"] === "PLANNER_RESPONSE")
				)
					superseded = true;
			},
		);
		if (
			superseded ||
			count !== 1 ||
			!matched ||
			!isFinalPlannerStep(matched) ||
			isTruncatedStep(matched) ||
			typeof matched["content"] !== "string" ||
			(candidate["created_at"] !== undefined &&
				matched["created_at"] !== undefined &&
				candidate["created_at"] !== matched["created_at"])
		)
			return undefined;
		return matched["content"];
	} catch {
		return undefined;
	}
}

function workerIdFromEnv(): string | undefined {
	const raw = process.env["AGENT_COMMS_WORKER_ID"]?.trim();
	return raw && POST_ID.test(raw) ? raw : undefined;
}

interface HookBackend {
	remote?: RemoteCommsClient;
	archivePath?: string;
	boardId?: string;
}

function resolveHookBackend(): HookBackend | undefined {
	const connection = resolveCommsClientConnection();
	if (connection) {
		return {
			remote: new RemoteCommsClient(connection),
			...(connection.boardId ? { boardId: connection.boardId } : {}),
		};
	}
	const archivePath = resolveCommsArchiveEnv();
	if (!archivePath) return undefined;
	const boardId = process.env["AGENT_COMMS_BOARD_ID"] || undefined;
	return {
		archivePath,
		...(boardId ? { boardId } : {}),
	};
}

function withLocalStore<T>(
	archivePath: string,
	write: boolean,
	fn: (store: BoardStore) => T,
): T {
	const store = new BoardStore(archivePath, write);
	try {
		return fn(store);
	} finally {
		store.close();
	}
}

async function bindHubWorkerIfApplicable(
	backend: HookBackend,
	action: HookAction,
	signal: AbortSignal,
): Promise<string | undefined> {
	if (action.isSubagent) return undefined;
	// Never trust env worker ID for AGY: shared `agy server` daemons inherit one env across all TUIs.
	const workerId = action.harness === "agy" ? undefined : workerIdFromEnv();
	const payload = {
		...(workerId ? { worker_id: workerId } : {}),
		harness: action.harness,
		harness_session_id: action.rawSessionId,
	};
	if (backend.remote) {
		try {
			const res = await backend.remote.bindWorker(payload, signal);
			return res.worker?.board_id;
		} catch {
			return undefined;
		}
	}
	if (!backend.archivePath || !existsSync(backend.archivePath))
		return undefined;
	try {
		const probe = withLocalStore(backend.archivePath, false, (store) =>
			store.peekHubWorkerBind(payload),
		);
		if (!probe.found) return undefined;
		if (!probe.needsWrite) return probe.worker?.board_id;
		const res = withLocalStore(backend.archivePath, true, (store) =>
			store.bindHubWorker(payload),
		);
		return res.worker?.board_id;
	} catch {
		return undefined;
	}
}

async function claimHubWorkerInbox(
	backend: HookBackend,
	action: HookAction,
	signal: AbortSignal,
): Promise<ClaimHubWorkerInboxResult | undefined> {
	if (action.isSubagent) return undefined;
	// Route by harness_session_id (conversationId / session_id) first so concurrent
	// workers sharing an AGY daemon never collide on daemon-inherited env vars.
	const bySession = {
		harness: action.harness,
		harness_session_id: action.rawSessionId,
	};
	const envWorkerId = action.harness === "agy" ? undefined : workerIdFromEnv();
	const byEnv = envWorkerId
		? {
				worker_id: envWorkerId,
				harness: action.harness,
				harness_session_id: action.rawSessionId,
			}
		: undefined;
	if (backend.remote) {
		try {
			const first = await backend.remote.claimWorkerInbox(bySession, signal);
			if (first.found || !byEnv) return first;
			return await backend.remote.claimWorkerInbox(byEnv, signal);
		} catch {
			// Older Comms servers without /api/hub/* must still serve Board/Notes hooks.
			return undefined;
		}
	}
	if (!backend.archivePath || !existsSync(backend.archivePath))
		return undefined;
	const fast = withLocalStore(backend.archivePath, false, (store) => {
		const sessionResult = store.peekHubWorkerClaimEmpty(bySession);
		if (sessionResult === undefined) return { target: bySession };
		if (sessionResult.found || !byEnv) return { result: sessionResult };
		const envResult = store.peekHubWorkerClaimEmpty(byEnv);
		return envResult === undefined ? { target: byEnv } : { result: envResult };
	});
	if ("result" in fast) {
		return fast.result.found ? fast.result : undefined;
	}
	return withLocalStore(backend.archivePath, true, (store) =>
		store.claimHubWorkerInbox(fast.target),
	);
}

async function stopPeekHubWorker(
	backend: HookBackend,
	action: HookAction,
	signal: AbortSignal,
): Promise<StopPeekHubWorkerResult | undefined> {
	if (action.isSubagent || !action.stop) return undefined;
	const latestReply =
		action.harness === "agy"
			? await extractAgyStopReply(action.stop)
			: action.stop.lastAssistantMessage;
	const boundedReply =
		latestReply !== undefined && latestReply.length > 0
			? truncateHubReply(latestReply)
			: undefined;
	const base = {
		harness: action.harness,
		harness_session_id: action.rawSessionId,
		...(boundedReply !== undefined ? { latest_reply: boundedReply } : {}),
		...(action.stop.terminationReason !== undefined
			? { termination_reason: action.stop.terminationReason }
			: {}),
		...(action.stop.continuationActive !== undefined
			? { continuation_active: action.stop.continuationActive }
			: {}),
	};
	const envWorkerId = action.harness === "agy" ? undefined : workerIdFromEnv();
	if (backend.remote) {
		try {
			const first = await backend.remote.stopPeekWorker(base, signal);
			if (first.found || !envWorkerId) return first;
			return await backend.remote.stopPeekWorker(
				{ ...base, worker_id: envWorkerId },
				signal,
			);
		} catch {
			return undefined;
		}
	}
	if (!backend.archivePath || !existsSync(backend.archivePath))
		return undefined;
	const matched = withLocalStore(backend.archivePath, false, (store) => {
		if (store.hasHubStopTarget(base)) return base;
		if (
			envWorkerId &&
			store.hasHubStopTarget({ ...base, worker_id: envWorkerId })
		)
			return { ...base, worker_id: envWorkerId };
		return undefined;
	});
	if (!matched) return undefined;
	return withLocalStore(backend.archivePath, true, (store) =>
		store.stopPeekHubWorker(matched),
	);
}

async function callSessionDelivery(
	backend: HookBackend,
	action: HookAction,
	signal: AbortSignal,
	boardIdOverride?: string,
): Promise<unknown> {
	const boardId = boardIdOverride ?? backend.boardId;
	const includeNotes = action.hookEventName === "SessionStart";
	const deliveryBody = {
		host: action.host,
		session_id: action.sessionId,
		...(action.deregister
			? { deregister: true }
			: { claim: true, ...(includeNotes ? { include_notes: true } : {}) }),
	};
	if (backend.remote) {
		return await backend.remote.sessionDelivery(
			{ ...(boardId ? { board_id: boardId } : {}), ...deliveryBody },
			signal,
		);
	}
	if (!backend.archivePath || !boardId) return undefined;
	const result = boardSessionDelivery(
		backend.archivePath,
		boardId,
		deliveryBody,
	);
	if (
		!includeNotes ||
		action.deregister ||
		!("session_ref" in result) ||
		typeof result.session_ref !== "string"
	)
		return result;
	const notesArchive =
		process.env["AGENT_COMMS_NOTES"]?.trim() ||
		join(dirname(backend.archivePath), "notes.sqlite");
	const store = new NotesStore(notesArchive, false);
	try {
		return {
			...result,
			recent_notes: store
				.recentNotes(result.session_ref, 5)
				.map((note) => note.path),
		};
	} finally {
		store.close();
	}
}

function escapeXmlAttr(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function escapeXmlText(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

const RESERVED_INBOX_ATTRS = new Set(["kind", "seq", "task_id", "task_token"]);

function formatInboxItem(item: HubInboxItem): string {
	const attrs: string[] = [
		`kind="${escapeXmlAttr(item.kind)}"`,
		`seq="${item.seq}"`,
	];
	for (const [k, v] of Object.entries(item.sender)) {
		if (/^[a-zA-Z0-9_-]+$/.test(k) && !RESERVED_INBOX_ATTRS.has(k))
			attrs.push(`${k}="${escapeXmlAttr(v)}"`);
	}
	if (item.task_id) attrs.push(`task_id="${escapeXmlAttr(item.task_id)}"`);
	if (item.task_token)
		attrs.push(`task_token="${escapeXmlAttr(item.task_token)}"`);
	return `<agent_comms_update ${attrs.join(" ")}>\n${escapeXmlText(item.body)}\n</agent_comms_update>`;
}

function formatHookContext(
	delivery: DeliveryPage | undefined,
	claimed: ClaimHubWorkerInboxResult | undefined,
): string | undefined {
	const sections: string[] = [];
	if (delivery) {
		const {
			session_ref: sessionRef,
			announcement_pending,
			results,
			recent_notes,
			has_more,
		} = delivery;
		if (announcement_pending)
			sections.push(
				`Comms session: "${sessionRef}". Pass {"session":"${sessionRef}"} on first board or notes call.`,
			);
		if (recent_notes?.length)
			sections.push(`Saved notes: ${recent_notes.join(", ")}`);
		if (results.length) {
			const threads = [...new Set(results.map(({ thread_id }) => thread_id))];
			sections.push(
				`Unread board updates → read relevant: ${threads.map((t) => `board({action:"read",thread:${JSON.stringify(t)}})`).join(", ")}${has_more ? " (+more queued)" : ""}`,
			);
		}
	}
	if (claimed?.found && claimed.items.length > 0) {
		for (const item of claimed.items) sections.push(formatInboxItem(item));
		if (claimed.has_more)
			sections.push("Additional worker updates are queued in Agent Comms.");
	}
	return sections.length ? sections.join("\n\n") : undefined;
}

export async function runCommsHook(host: HookHost): Promise<void> {
	let payload: unknown;
	try {
		payload = await readHookInput();
	} catch {
		if (host === "antigravity") console.log(JSON.stringify({}));
		else
			console.log(
				JSON.stringify({
					systemMessage: "Agent Comms: invalid hook input.",
				}),
			);
		return;
	}
	const action =
		host === "claude"
			? parseClaudeHook(payload)
			: host === "codex"
				? parseCodexHook(payload)
				: parseAntigravityHook(payload);
	if (!action) {
		if (host === "antigravity") console.log(JSON.stringify({}));
		return;
	}

	try {
		const backend = resolveHookBackend();
		if (!backend) {
			if (host === "antigravity") console.log(JSON.stringify({}));
			return;
		}
		const hookSignal = AbortSignal.timeout(4_000);
		if (action.hookEventName === "Stop") {
			const peek = await stopPeekHubWorker(backend, action, hookSignal);
			if (host === "antigravity" && peek?.found && peek.should_continue) {
				console.log(
					JSON.stringify({
						decision: "continue",
						reason: peek.reason ?? "Pending Agent Comms updates.",
					}),
				);
				return;
			}
			console.log(JSON.stringify({}));
			return;
		}

		let workerBoardId: string | undefined;
		if (action.hookEventName === "SessionStart") {
			workerBoardId = await bindHubWorkerIfApplicable(
				backend,
				action,
				hookSignal,
			);
		}

		const claimed = action.deregister
			? undefined
			: await claimHubWorkerInbox(backend, action, hookSignal);
		const boardId = workerBoardId ?? claimed?.board_id ?? backend.boardId;

		let delivery: DeliveryPage | undefined;
		if (boardId || backend.remote) {
			try {
				const response = await callSessionDelivery(
					backend,
					action,
					hookSignal,
					boardId,
				);
				if (response && !action.deregister) {
					if (!isDelivery(response))
						throw new Error(
							"Agent Comms returned invalid session delivery data.",
						);
					delivery = response;
				}
			} catch (error) {
				// Board-independent direct workers must still receive worker inbox updates
				// even when no default board is configured on the server.
				if (!claimed?.found) throw error;
			}
		}

		if (action.deregister) {
			if (host === "antigravity") console.log(JSON.stringify({}));
			return;
		}

		const context = formatHookContext(delivery, claimed);
		if (!context) {
			if (host === "antigravity") console.log(JSON.stringify({}));
			return;
		}
		if (host === "antigravity") {
			console.log(
				JSON.stringify({
					injectSteps: [{ systemMessage: { systemMessage: context } }],
				}),
			);
			return;
		}
		console.log(
			JSON.stringify({
				hookSpecificOutput: {
					hookEventName: action.hookEventName,
					additionalContext: context,
				},
			}),
		);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Comms delivery failed.";
		if (host === "antigravity") {
			console.error(`Agent Comms: ${message}`);
			console.log(JSON.stringify({}));
		} else {
			console.log(JSON.stringify({ systemMessage: `Agent Comms: ${message}` }));
		}
	}
}
