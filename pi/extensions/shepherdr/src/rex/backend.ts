import { watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { CoreAdmission } from "../core/admission.js";
import { piExecutable } from "../core/pi-executable.mjs";
import type { TerminalPeer } from "../core/terminal-peer.mjs";
import {
	rollbackCreatedLocation,
	type StartAgentParams,
	type StartedAgent,
	UnstartedAgentLaunchError,
} from "../launch-contract.js";
import {
	findSavedNotesSessions,
	readSavedNotesSession,
} from "../remote/notes-reader.mjs";
import { openPeerChannel } from "../remote/shepherdr-channel.mjs";
import { requestContext } from "../remote/shepherdr-context.mjs";
import {
	sendPeerCommands,
	sendPeerExtensionReply,
	sendPeerFocus,
	sendPeerMessage,
} from "../remote/shepherdr-peer.mjs";
import { readSessionHeader } from "../remote/shepherdr-session.mjs";
import type {
	TerminalClient,
	TerminalIdentity,
	TerminalMachine,
	TerminalReadResult,
} from "../terminal-backend.js";
import type {
	AgentStatus,
	ExtensionReply,
	FocusRequest,
	PaneInfo,
	PeerChannel,
	PeerCommand,
	PeerDelivery,
	PeerMessage,
	SessionSnapshot,
} from "../types.js";
import {
	readAllRexBlockBindings,
	readRexBlockBinding,
	type RexBlockBinding,
	rexBlockBindingDir,
	rexBlockBindingPath,
} from "./binding.js";
import {
	rexApiCall,
	rexBlockCall,
	type RexBlockSummary,
	rexCapture,
	rexCloseBlock,
	RexError,
	type RexEventEnvelope,
	type RexEventStream,
	type RexProgramStatusRecord,
	rexResolveBlockSession,
	rexServerStatus,
	rexSessionList,
	rexSessionListBlocks,
	rexSessionView,
	type RexSessionView,
	spawnRexEvents,
} from "./cli.js";
import { rexBlockId } from "./env.js";

const REX_SHELL_FLAVOR = "com.superlogical.terminal.shell";
const RELEVANT_BLOCK_EVENTS = new Set([
	"child_exited",
	"program_status_changed",
	"program_status_removed",
	"pwd_changed",
	"title_changed",
]);
const IGNORED_SESSION_EVENTS = new Set([
	"client_connected",
	"client_disconnected",
	"client_connection_changed",
	"active_window_changed",
	"keymap_changed",
	"tailscale_status_changed",
]);

// Pi reloads extension modules, but worker ownership lasts until the process quits.
const ownershipKey = Symbol.for("pi-shepherdr.rex.parentLifetimeBlocks");
const placementKey = Symbol.for("pi-shepherdr.rex.placement");
const owner = process as NodeJS.Process & {
	[ownershipKey]?: Set<string>;
	[placementKey]?: Promise<void>;
};
const owned = (owner[ownershipKey] ??= new Set<string>());

export async function closeParentLifetimeBlocks(): Promise<void> {
	await owner[placementKey];
	await Promise.allSettled(
		[...owned].map(async (blockId) => {
			const sessionId = await rexResolveBlockSession(blockId);
			if (sessionId) await rexCloseBlock(sessionId, blockId);
			owned.delete(blockId);
		}),
	);
}

function isRexBlockId(value: string): boolean {
	return value.startsWith("block:") && value.length > "block:".length;
}

function mapProgramStatus(records: RexProgramStatusRecord[]): AgentStatus {
	const piRecord = records.find(
		(record) => record.app === "pi" || record.effective_app === "pi",
	);
	const record = piRecord ?? records[0];
	if (!record) return "unknown";
	const state = record.state;
	if (state === "error") return "done";
	if (
		state === "idle" ||
		state === "working" ||
		state === "blocked" ||
		state === "done"
	)
		return state;
	return "unknown";
}

function readStatusRecords(
	result: Record<string, unknown>,
): RexProgramStatusRecord[] {
	const raw = result["records"];
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((entry) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
		const record = entry as Record<string, unknown>;
		if (typeof record["state"] !== "string") return [];
		return [
			{
				state: record["state"],
				...(typeof record["id"] === "string" ? { id: record["id"] } : {}),
				...(typeof record["app"] === "string" ? { app: record["app"] } : {}),
				...(typeof record["effective_app"] === "string"
					? { effective_app: record["effective_app"] }
					: {}),
				...(typeof record["title"] === "string"
					? { title: record["title"] }
					: {}),
				...(typeof record["msg"] === "string" ? { msg: record["msg"] } : {}),
				...(typeof record["updated_at"] === "string"
					? { updated_at: record["updated_at"] }
					: {}),
			},
		];
	});
}

function parsePwd(value: unknown): string | undefined {
	if (typeof value !== "string" || !value) return undefined;
	if (value.startsWith("file://")) {
		try {
			return fileURLToPath(value);
		} catch {
			return undefined;
		}
	}
	return value;
}

function extractBlockIds(result: Record<string, unknown>): string[] {
	const ids = result["block_ids"];
	if (!Array.isArray(ids)) return [];
	return ids.filter((id): id is string => typeof id === "string" && !!id);
}

function findBlockInView(
	view: RexSessionView,
	blockId: string,
): { block: RexBlockSummary; windowId?: string } | undefined {
	for (const win of view.windows ?? []) {
		for (const layer of win.layers) {
			const found = layer.blocks.find((block) => block.block_id === blockId);
			if (found)
				return {
					block: { ...found, window_id: win.window_id },
					windowId: win.window_id,
				};
		}
	}
	return undefined;
}

function isRexNotFound(error: unknown): boolean {
	return (
		error instanceof RexError &&
		(error.kind === "not_found" || error.kind === "session_not_found")
	);
}

export async function verifyLocalRexBlock(
	blockId: string,
	signal?: AbortSignal,
): Promise<{ hostId: string; sessionId: string }> {
	const status = await rexServerStatus(signal);
	const sessionId = await rexResolveBlockSession(blockId, signal);
	if (!sessionId) {
		throw new RexError(
			`Shepherdr could not activate on Rex: REX_BLOCK (${blockId}) is not a live block on the local Rex server.`,
			"unavailable",
		);
	}
	const blocks = await rexSessionListBlocks(sessionId, signal);
	const self = blocks.find((block) => block.block_id === blockId);
	if (!self) {
		throw new RexError(
			`Shepherdr could not activate on Rex: REX_BLOCK (${blockId}) is not a live block in session ${sessionId}.`,
			"unavailable",
		);
	}
	if (self.host_id && self.host_id !== status.host_id) {
		throw new RexError(
			`Shepherdr could not activate on Rex: REX_BLOCK (${blockId}) does not belong to the local Rex host.`,
			"unavailable",
		);
	}
	return { hostId: status.host_id, sessionId };
}

export class RexConnection implements TerminalClient {
	readonly operatorPrefix = "rex";
	readonly isRemote = false;
	readonly reader = undefined;
	readonly admission = new CoreAdmission("rex");
	private readonly lifetime = new AbortController();
	private readonly focusChannels = new Set<PeerChannel>();
	private readonly eventStreams = new Set<RexEventStream>();
	private readonly blockId: string;
	private readonly peer: TerminalPeer = {
		terminal: (address) => this.getPeerTerminal(address),
		closeTerminal: (address) => this.closeTerminal(address),
	};
	private hostId: string | undefined;

	get selfTerminalId(): string {
		return this.blockId;
	}

	constructor(blockId: string | undefined = rexBlockId()) {
		if (!blockId) {
			throw new RexError(
				"Rex backend requires REX_BLOCK to be set without HC_TERMINAL_SOCKET.",
				"unavailable",
			);
		}
		this.blockId = blockId;
	}

	close(): void {
		this.lifetime.abort();
		this.admission.close();
		for (const channel of this.focusChannels) channel.close();
		this.focusChannels.clear();
		for (const stream of this.eventStreams) stream.close();
		this.eventStreams.clear();
	}

	async localIdentity(): Promise<TerminalIdentity> {
		const { hostId } = await verifyLocalRexBlock(
			this.blockId,
			this.lifetime.signal,
		);
		this.hostId = hostId;
		return { id: hostId, name: hostname() };
	}

	async machineIdentity(): Promise<{ host: string; session: string }> {
		const identity = await this.localIdentity();
		return { host: hostname(), session: identity.id };
	}

	async machines(): Promise<TerminalMachine[]> {
		return [];
	}

	private async ensureHostId(signal?: AbortSignal): Promise<string> {
		if (this.hostId) return this.hostId;
		const status = await rexServerStatus(signal);
		this.hostId = status.host_id;
		return this.hostId;
	}

	private async buildPane(
		sessionId: string,
		block: RexBlockSummary,
		binding: RexBlockBinding | undefined,
		requireStatus = true,
	): Promise<PaneInfo> {
		let agentStatus: AgentStatus = "unknown";
		let cwd: string | undefined;
		if (binding) {
			const [statusResult, pwdResult] = await Promise.allSettled([
				rexBlockCall(sessionId, block.block_id, "program_status", undefined, {
					timeoutMs: 5_000,
					signal: this.lifetime.signal,
				}),
				rexBlockCall(sessionId, block.block_id, "pwd", undefined, {
					timeoutMs: 5_000,
					signal: this.lifetime.signal,
				}),
			]);
			if (statusResult.status === "fulfilled")
				agentStatus = mapProgramStatus(readStatusRecords(statusResult.value));
			else if (requireStatus) throw statusResult.reason;
			if (pwdResult.status === "fulfilled")
				cwd = parsePwd(pwdResult.value["pwd"]);
		}
		const name =
			block.label && block.label !== "shell" ? block.label : undefined;
		return {
			pane_id: block.block_id,
			terminal_id: block.block_id,
			workspace_id: sessionId,
			...(block.window_id ? { tab_id: block.window_id } : {}),
			agent: binding ? "pi" : null,
			agent_status: agentStatus,
			...(binding?.worker ? { worker: true as const } : {}),
			interactive_ready: Boolean(binding),
			launch_pending: false,
			...(cwd ? { cwd } : {}),
			...(block.label ? { label: block.label } : {}),
			...(name ? { name } : {}),
			...(binding
				? {
						agent_session: {
							agent: "pi",
							kind: "path" as const,
							source: "pi.session_file",
							value: binding.sessionFile,
						},
					}
				: {}),
		};
	}

	async getSnapshot(): Promise<SessionSnapshot> {
		const hostId = await this.ensureHostId(this.lifetime.signal);
		const [bindings, sessions] = await Promise.all([
			readAllRexBlockBindings(hostId),
			rexSessionList(this.lifetime.signal),
		]);
		const views = await Promise.all(
			sessions.map(async (session) => {
				try {
					return await rexSessionView(session.session_id, this.lifetime.signal);
				} catch (error) {
					if (error instanceof RexError && error.kind === "session_not_found")
						return undefined;
					throw error;
				}
			}),
		);
		const workspaces: SessionSnapshot["workspaces"] = [];
		const tabs: SessionSnapshot["tabs"] = [];
		const paneTasks: Array<Promise<PaneInfo | undefined>> = [];
		for (const view of views) {
			if (!view) continue;
			workspaces.push({
				workspace_id: view.session_id,
				label: view.label || view.session_id,
			});
			for (const win of view.windows ?? []) {
				tabs.push({
					tab_id: win.window_id,
					workspace_id: view.session_id,
					label: win.label || win.window_id,
				});
				for (const layer of win.layers) {
					for (const block of layer.blocks) {
						if (block.host_id && block.host_id !== hostId) continue;
						paneTasks.push(
							this.buildPane(
								view.session_id,
								{ ...block, window_id: win.window_id },
								bindings.get(block.block_id),
								false,
							).catch((error) => {
								if (isRexNotFound(error)) return undefined;
								throw error;
							}),
						);
					}
				}
			}
		}
		const panes = (await Promise.all(paneTasks)).filter(
			(pane): pane is PaneInfo => pane !== undefined,
		);
		return {
			panes,
			agents: panes.filter((pane) => pane.agent === "pi"),
			tabs,
			workspaces,
		};
	}

	async getAgent(target: string): Promise<PaneInfo> {
		const hostId = await this.ensureHostId(this.lifetime.signal);
		if (isRexBlockId(target)) {
			const sessionId = await rexResolveBlockSession(
				target,
				this.lifetime.signal,
			);
			if (!sessionId)
				throw new RexError(
					`No live Rex block matches ${JSON.stringify(target)}`,
					"not_found",
				);
			const [view, binding] = await Promise.all([
				rexSessionView(sessionId, this.lifetime.signal),
				readRexBlockBinding(target, hostId),
			]);
			const located = findBlockInView(view, target);
			let block = located?.block;
			if (!block) {
				const blocks = await rexSessionListBlocks(
					sessionId,
					this.lifetime.signal,
				);
				block = blocks.find((entry) => entry.block_id === target);
			}
			if (!block)
				throw new RexError(
					`No live Rex block matches ${JSON.stringify(target)}`,
					"not_found",
				);
			if (block.host_id && block.host_id !== hostId)
				throw new RexError(
					`Rex block ${JSON.stringify(target)} does not belong to the local host`,
					"not_found",
				);
			return this.buildPane(sessionId, block, binding, true);
		}
		const snapshot = await this.getSnapshot();
		const matches = snapshot.agents.filter((agent) => agent.name === target);
		if (matches.length > 1)
			throw new Error("Agent name is ambiguous; use its Rex block ID");
		const agent = matches[0];
		if (!agent)
			throw new RexError(
				`No Pi agent matches ${JSON.stringify(target)}; use the exact block ID returned by spawn/find`,
				"not_found",
			);
		return agent;
	}

	async getCurrentPane(): Promise<PaneInfo> {
		return this.getAgent(this.blockId);
	}

	async inspectTerminal(terminalId: string): Promise<PaneInfo | "closed"> {
		try {
			return await this.getAgent(terminalId);
		} catch (error) {
			if (isRexNotFound(error)) return "closed";
			throw error;
		}
	}

	async readTerminal(
		terminalId: string,
		lines: number,
	): Promise<TerminalReadResult> {
		const sessionId = await rexResolveBlockSession(
			terminalId,
			this.lifetime.signal,
		);
		if (!sessionId)
			throw new RexError(
				`No live Rex block matches ${JSON.stringify(terminalId)}`,
				"not_found",
			);
		const raw = await rexCapture(sessionId, terminalId, {
			timeoutMs: 10_000,
			signal: this.lifetime.signal,
		});
		if (lines <= 0) return { text: raw, truncated: false };
		const normalized = raw.replace(/\r?\n$/, "");
		const allLines = normalized ? normalized.split(/\r?\n/) : [];
		if (allLines.length <= lines) return { text: raw, truncated: false };
		return {
			text: allLines.slice(-lines).join("\n"),
			truncated: true,
		};
	}

	async startAgent(
		params: StartAgentParams,
		cwd: string,
		args: string[],
		signal?: AbortSignal,
	): Promise<StartedAgent> {
		let entered = false;
		try {
			return await this.admission.run(
				"launch",
				() => {
					entered = true;
					return this.launchAgent(params, cwd, args, signal);
				},
				signal,
			);
		} catch (error) {
			if (!entered) throw new UnstartedAgentLaunchError(error);
			throw error;
		}
	}

	private async launchAgent(
		params: StartAgentParams,
		cwd: string,
		args: string[],
		signal?: AbortSignal,
	): Promise<StartedAgent> {
		signal?.throwIfAborted();
		const placement = params.placement ?? "terminal";
		if (placement !== "new_tab" && placement !== "terminal") {
			throw new UnstartedAgentLaunchError(
				"Choose terminal or new_tab placement for Rex",
			);
		}
		const hostId = await this.ensureHostId(signal);
		const executable = await piExecutable(cwd);
		signal?.throwIfAborted();
		const blockNode = {
			block: {
				flavor: REX_SHELL_FLAVOR,
				label: params.name,
				options: {
					// The terminal flavor is the PTY; a login shell's interactive startup can prompt before Pi.
					shell: "none",
					command: [executable, ...args],
					cwd,
					// Rex persists block options. Never copy the controller environment.
					env: {
						PATH: process.env["PATH"],
						HC_TERMINAL_SOCKET: null,
						HC_TERMINAL_ID: null,
					},
					size: { columns: 120, rows: 40 },
					exit: { on_completion: false },
				},
			},
		};
		const { sessionId, blockId } = await this.enqueuePlacement(async () => {
			this.lifetime.signal.throwIfAborted();
			signal?.throwIfAborted();
			const placed = await this.placeWorker(blockNode, params, signal);
			if (!params.outliveParent) owned.add(placed.blockId);
			return placed;
		});
		const cleanup = { id: blockId };
		try {
			signal?.throwIfAborted();
			const agent = await this.waitReady(blockId, sessionId, hostId, signal);
			signal?.throwIfAborted();
			return { agent: { ...agent, cwd }, id: blockId, cleanup };
		} catch (error) {
			return rollbackCreatedLocation(this, cleanup, error);
		}
	}

	private enqueuePlacement<T>(task: () => Promise<T>): Promise<T> {
		const run = (owner[placementKey] ?? Promise.resolve()).then(task);
		owner[placementKey] = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async placeWorker(
		blockNode: Record<string, unknown>,
		params: StartAgentParams,
		signal?: AbortSignal,
	): Promise<{ sessionId: string; blockId: string }> {
		const sessionId = await rexResolveBlockSession(this.blockId, signal);
		if (!sessionId) {
			throw new RexError(
				`REX_BLOCK (${this.blockId}) is not a live block on the local Rex server`,
				"unavailable",
			);
		}
		const requested = params.workspace?.trim();
		if (requested && requested !== sessionId) {
			throw new UnstartedAgentLaunchError(
				"Rex workers stay in the visible session. A separate workspace is not shown as a tab.",
			);
		}
		if (params.placement === "new_tab") {
			const created = await rexApiCall(
				"session.new_window",
				{
					session_id: sessionId,
					window_label: params.name,
					focus: false,
					layout: blockNode,
				},
				{ sessionId, timeoutMs: 10_000 },
			);
			const windowId = created["window_id"];
			const ids = extractBlockIds(created);
			if (typeof windowId !== "string" || !windowId || ids.length === 0) {
				throw new Error(
					"Rex did not create the agents tab. Inspect the session before retrying.",
				);
			}
			return { sessionId, blockId: ids[0]! };
		}
		const view = await rexSessionView(sessionId, signal);
		const windowId = findBlockInView(view, this.blockId)?.windowId;
		const existing = view.windows?.find((win) => win.window_id === windowId);
		if (!existing)
			throw new UnstartedAgentLaunchError(
				"Cannot locate the controller’s Rex tab",
			);
		return this.placeFloatingWorker(
			sessionId,
			existing.window_id,
			blockNode,
			signal,
		);
	}

	private async placeFloatingWorker(
		sessionId: string,
		windowId: string,
		layout: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<{ sessionId: string; blockId: string }> {
		signal?.throwIfAborted();
		const options = { sessionId, timeoutMs: 10_000 };
		const created = await rexApiCall(
			"session.new_layer",
			{
				session_id: sessionId,
				window_id: windowId,
				bounds: [0.1, 0.1, 0.8, 0.8],
				focus: false,
				layout,
			},
			options,
		);
		const [blockId] = extractBlockIds(created);
		if (!blockId)
			throw new Error(
				"Rex returned no worker block ID; inspect the session before retrying.",
			);
		try {
			const layerId = created["layer_id"];
			if (typeof layerId !== "string" || !layerId)
				throw new Error("Rex returned no worker layer ID.");
			await rexApiCall(
				"session.set_layer_state",
				{
					session_id: sessionId,
					layer_id: layerId,
					state: "minimized",
				},
				options,
			);
			return { sessionId, blockId };
		} catch (error) {
			await rexCloseBlock(sessionId, blockId).catch(() => undefined);
			throw error;
		}
	}

	private async waitReady(
		blockId: string,
		sessionId: string,
		hostId: string,
		signal?: AbortSignal,
	): Promise<PaneInfo> {
		const dir = rexBlockBindingDir();
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const targetFile = basename(rexBlockBindingPath(blockId));
		const abort = new AbortController();
		let settled = false;
		let resolve!: (agent: PaneInfo) => void;
		let reject!: (error: unknown) => void;
		const ready = new Promise<PaneInfo>((yes, no) => {
			resolve = yes;
			reject = no;
		});
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		const succeed = (agent: PaneInfo) => {
			if (settled) return;
			settled = true;
			resolve(agent);
		};
		const onAbort = () =>
			fail(signal?.reason ?? new Error("Agent launch cancelled"));
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
		const timer = setTimeout(
			() =>
				fail(
					new Error(
						`Timed out waiting for Rex block ${blockId} to publish its Pi session; inspect its output`,
					),
				),
			30_000,
		);
		let retry: ReturnType<typeof setTimeout> | undefined;
		let checking = false;
		let recheck = false;
		const checkBinding = async () => {
			if (settled || abort.signal.aborted) return;
			if (checking) {
				recheck = true;
				return;
			}
			checking = true;
			try {
				do {
					recheck = false;
					const binding = await readRexBlockBinding(blockId, hostId);
					if (!binding || settled || abort.signal.aborted) continue;
					const pane = await this.getAgent(blockId);
					succeed(pane);
					return;
				} while (recheck && !settled && !abort.signal.aborted);
			} catch (error) {
				if (isRexNotFound(error)) {
					fail(
						new Error(
							`Rex block ${blockId} exited before publishing its Pi session`,
						),
					);
				} else if (!settled && !abort.signal.aborted) {
					clearTimeout(retry);
					retry = setTimeout(() => void checkBinding(), 250);
				}
			} finally {
				checking = false;
			}
		};
		const watcher = watch(dir, (_event, file) => {
			if (file === null || file === targetFile) void checkBinding();
		});
		watcher.on("error", () => undefined);
		const stream = spawnRexEvents({
			sessionId,
			signal: abort.signal,
			onEvent: (event) => {
				if (settled) return;
				if (event.type === "block_closed" && event.blockId === blockId) {
					fail(
						new Error(
							`Rex block ${blockId} closed before publishing its Pi session`,
						),
					);
					return;
				}
				if (event.type === "block_event" && event.blockId === blockId) {
					if (event.name === "child_exited") {
						const exitError =
							typeof event.payload["error"] === "string"
								? ` (${event.payload["error"]})`
								: "";
						fail(
							new Error(
								`Rex block ${blockId} exited before publishing its Pi session${exitError}`,
							),
						);
						return;
					}
					if (event.name === "program_status_changed") {
						const record =
							event.payload["record"] &&
							typeof event.payload["record"] === "object"
								? (event.payload["record"] as Record<string, unknown>)
								: undefined;
						if (record?.["state"] === "blocked") {
							void checkBinding();
						} else if (record?.["state"] === "error") {
							fail(
								new Error(
									`Rex block ${blockId} reported an error during startup; inspect its output`,
								),
							);
						}
					}
				}
			},
		});
		void stream.closed.then(async (error) => {
			if (settled || abort.signal.aborted) return;
			const liveSession = await rexResolveBlockSession(
				blockId,
				abort.signal,
			).catch(() => undefined);
			if (!liveSession) {
				fail(
					new Error(
						`Rex block ${blockId} exited before publishing its Pi session`,
					),
				);
			} else if (error) {
				void checkBinding();
			}
		});
		void rexResolveBlockSession(blockId, abort.signal)
			.then((liveSession) => {
				if (!liveSession)
					fail(
						new Error(
							`Rex block ${blockId} exited before publishing its Pi session`,
						),
					);
			})
			.catch(() => undefined);
		void checkBinding();
		try {
			return await ready;
		} finally {
			settled = true;
			clearTimeout(timer);
			clearTimeout(retry);
			signal?.removeEventListener("abort", onAbort);
			watcher.close();
			abort.abort();
			stream.close();
		}
	}

	async closeTerminal(terminalId: string): Promise<void> {
		const sessionId = await rexResolveBlockSession(terminalId);
		if (sessionId) await rexCloseBlock(sessionId, terminalId);
		owned.delete(terminalId);
	}

	async subscribe(
		targets: ReadonlySet<string>,
		onChange: () => void,
		onDisconnect: (error?: Error) => void,
		signal?: AbortSignal,
	): Promise<() => void> {
		let closed = false;
		const shouldNotify = (event: RexEventEnvelope): boolean => {
			if (IGNORED_SESSION_EVENTS.has(event.type)) return false;
			if (event.type === "block_event") {
				return Boolean(
					event.blockId &&
					targets.has(event.blockId) &&
					event.name &&
					RELEVANT_BLOCK_EVENTS.has(event.name),
				);
			}
			if (event.type === "block_closed" || event.type === "block_owner_changed")
				return Boolean(event.blockId && targets.has(event.blockId));
			return true;
		};
		const stream = spawnRexEvents({
			...(signal ? { signal } : {}),
			onEvent: (event) => {
				if (!closed && shouldNotify(event)) onChange();
			},
		});
		this.eventStreams.add(stream);
		const stop = () => {
			closed = true;
			this.eventStreams.delete(stream);
			stream.close();
		};
		void stream.closed.then((error) => {
			this.eventStreams.delete(stream);
			if (!closed && !signal?.aborted && !this.lifetime.signal.aborted)
				onDisconnect(error);
		});
		return stop;
	}

	peekTerminal(): Promise<void> {
		return Promise.reject(
			new Error("Peeking workers is not supported in Rex yet."),
		);
	}

	async focusWindow(terminalId: string): Promise<void> {
		if (!isRexBlockId(terminalId)) {
			throw Object.assign(new Error("Focus requires a local Rex block ID"), {
				code: "SHEPHERDR_DELIVERY_REJECTED",
			});
		}
		const sessionId = await rexResolveBlockSession(
			terminalId,
			this.lifetime.signal,
		);
		if (!sessionId) {
			throw Object.assign(
				new Error(`No live Rex block matches ${JSON.stringify(terminalId)}`),
				{ code: "SHEPHERDR_DELIVERY_REJECTED" },
			);
		}
		await rexApiCall(
			"session.focus_block",
			{ session_id: sessionId, block_id: terminalId },
			{ sessionId, timeoutMs: 5_000, signal: this.lifetime.signal },
		);
	}

	async directory(
		_value: string | undefined,
		_fallback: string,
	): Promise<string> {
		throw new Error("Use local directory resolution on the local Rex backend");
	}

	private async getPeerTerminal(blockId: string) {
		if (!isRexBlockId(blockId))
			throw new Error("Use an exact Rex block ID from this machine");
		const hostId = await this.ensureHostId(this.lifetime.signal);
		const sessionId = await rexResolveBlockSession(
			blockId,
			this.lifetime.signal,
		);
		if (!sessionId)
			throw new RexError(
				`No live Rex block matches ${JSON.stringify(blockId)}`,
				"not_found",
			);
		const [blocks, binding] = await Promise.all([
			rexSessionListBlocks(sessionId, this.lifetime.signal),
			readRexBlockBinding(blockId, hostId),
		]);
		const block = blocks.find((entry) => entry.block_id === blockId);
		if (!block || (block.host_id && block.host_id !== hostId))
			throw new RexError(
				`No live local Rex block matches ${JSON.stringify(blockId)}`,
				"not_found",
			);
		return {
			pane_id: blockId,
			terminal_id: blockId,
			agent: binding ? "pi" : null,
			...(binding
				? {
						agent_session: {
							agent: "pi",
							kind: "path" as const,
							source: "pi.session_file",
							value: binding.sessionFile,
						},
					}
				: {}),
		};
	}

	sendMessage(agent: PaneInfo, message: PeerMessage): Promise<PeerDelivery> {
		return sendPeerMessage(this.peer, agent, message);
	}

	commands(agent: PaneInfo): Promise<PeerCommand[]> {
		return sendPeerCommands(this.peer, agent);
	}

	replyExtension(agent: PaneInfo, reply: ExtensionReply): Promise<string> {
		return sendPeerExtensionReply(this.peer, agent, reply);
	}

	focus(agent: PaneInfo, request: FocusRequest): Promise<unknown> {
		return sendPeerFocus(this.peer, agent, request);
	}

	async openFocusChannel(
		agent: PaneInfo,
		request: FocusRequest,
	): Promise<PeerChannel> {
		this.lifetime.signal.throwIfAborted();
		const channel = await openPeerChannel(this.peer, agent, request);
		if (this.lifetime.signal.aborted) {
			channel.close();
			this.lifetime.signal.throwIfAborted();
		}
		this.focusChannels.add(channel);
		channel.onClose(() => this.focusChannels.delete(channel));
		return channel;
	}

	requestContext(
		path: string,
		request: unknown,
		signal?: AbortSignal,
	): Promise<unknown> {
		return requestContext(path, request, signal);
	}

	readSavedSession(
		path: string,
		history: boolean,
		signal?: AbortSignal,
	): Promise<unknown> {
		return this.admission.run(
			"bulk",
			() => readSavedNotesSession(path, signal, history),
			signal,
		);
	}

	async sessionHeader(
		path: string,
		signal?: AbortSignal,
	): Promise<{ id: string; cwd: string }> {
		signal?.throwIfAborted();
		return readSessionHeader(path);
	}

	findSavedSessions(threadId: string, signal?: AbortSignal): Promise<unknown> {
		signal?.throwIfAborted();
		return this.admission.run(
			"bulk",
			() => findSavedNotesSessions(threadId, signal),
			signal,
		);
	}

	startContextRelay(): Promise<void> {
		return Promise.reject(
			new Error("Local context routes use the controller session"),
		);
	}

	contextRelayPath(): string {
		throw new Error(
			"Shared context relay is unavailable on the local Rex backend.",
		);
	}
}
