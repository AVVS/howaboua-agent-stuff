import { watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { CoreAdmission } from "../core/admission.js";
import type { CoreConnection } from "../core/backend.js";
import type { CoreMachine } from "../core/machines.js";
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
	AgentStatus,
	ExtensionReply,
	FocusRequest,
	PaneInfo,
	PeerChannel,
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
	type RexBlockSummary,
	type RexEventEnvelope,
	type RexEventStream,
	type RexProgramStatusRecord,
	type RexSessionView,
	rexApiCall,
	rexBlockCall,
	rexCapture,
	rexCloseBlock,
	rexDestroySession,
	RexError,
	rexResolveBlockSession,
	rexServerStatus,
	rexSessionList,
	rexSessionListBlocks,
	rexSessionView,
	spawnRexEvents,
} from "./cli.js";
import { rexBlockId } from "./env.js";
import type { HarnessKind, ResolvedHarness } from "../harness.js";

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

function isRexBlockId(value: string): boolean {
	return value.startsWith("block:") && value.length > "block:".length;
}

function extractBlockIds(result: Record<string, unknown>): string[] {
	const ids = result["block_ids"];
	if (!Array.isArray(ids)) return [];
	return ids.filter((id): id is string => typeof id === "string" && !!id);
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

export class RexConnection {
	private readonly lifetime = new AbortController();
	private readonly focusChannels = new Set<PeerChannel>();
	private readonly eventStreams = new Set<RexEventStream>();
	private readonly externalBlocks = new Map<string, HarnessKind>();
	private readonly peer: TerminalPeer = {
		terminal: (address) => this.getPeerTerminal(address),
		closeTerminal: (address) => this.closeTerminal(address),
	};
	private hostId: string | undefined;
	private readonly blockId: string | null;
	private get controllerBlockId(): string {
		if (!this.blockId)
			throw new Error("Rex placement requires a Rex controller");
		return this.blockId;
	}
	readonly remote: CoreMachine | undefined = undefined;
	readonly reader: undefined = undefined;
	readonly admission: CoreAdmission;

	constructor(blockId: string | null | undefined = rexBlockId()) {
		if (blockId === undefined)
			throw new RexError(
				"Rex backend requires REX_BLOCK to be set without HC_TERMINAL_SOCKET.",
				"unavailable",
			);
		this.blockId = blockId;
		this.admission = new CoreAdmission("rex", undefined);
	}

	close(): void {
		this.lifetime.abort();
		this.admission.close();
		for (const channel of this.focusChannels) channel.close();
		this.focusChannels.clear();
		for (const stream of this.eventStreams) stream.close();
		this.eventStreams.clear();
	}

	async coreIdentity(): Promise<{ id: string; name: string }> {
		const status = await rexServerStatus(this.lifetime.signal);
		if (this.blockId === null) {
			this.hostId = status.host_id;
			return { id: status.host_id, name: hostname() };
		}
		const sessionId = await rexResolveBlockSession(
			this.controllerBlockId,
			this.lifetime.signal,
		);
		if (!sessionId) {
			throw new RexError(
				`Shepherdr could not activate on Rex: REX_BLOCK (${this.controllerBlockId}) is not a live block on the local Rex server.`,
				"unavailable",
			);
		}
		const blocks = await rexSessionListBlocks(sessionId, this.lifetime.signal);
		const self = blocks.find(
			(block) => block.block_id === this.controllerBlockId,
		);
		if (!self) {
			throw new RexError(
				`Shepherdr could not activate on Rex: REX_BLOCK (${this.controllerBlockId}) is not a live block in session ${sessionId}.`,
				"unavailable",
			);
		}
		if (self.host_id && self.host_id !== status.host_id) {
			throw new RexError(
				`Shepherdr could not activate on Rex: REX_BLOCK (${this.controllerBlockId}) does not belong to the local Rex host.`,
				"unavailable",
			);
		}
		this.hostId = status.host_id;
		return { id: status.host_id, name: hostname() };
	}

	private async ensureHostId(signal?: AbortSignal): Promise<string> {
		if (this.hostId) return this.hostId;
		const status = await rexServerStatus(signal);
		this.hostId = status.host_id;
		return this.hostId;
	}

	machines(): Promise<CoreMachine[]> {
		return Promise.resolve([]);
	}

	async machineIdentity(): Promise<{ host: string; session: string }> {
		const identity = await this.coreIdentity();
		return { host: hostname(), session: identity.id };
	}

	requestContext(
		path: string,
		request: unknown,
		signal?: AbortSignal,
	): Promise<unknown> {
		return requestContext(path, request, signal);
	}

	async readSavedSession(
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

	async findSavedSessions(
		threadId: string,
		signal?: AbortSignal,
	): Promise<unknown> {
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

	directory(): Promise<string> {
		return Promise.reject(
			new Error("Use local directory resolution on the local Rex backend"),
		);
	}

	sendMessage(agent: PaneInfo, message: PeerMessage) {
		if (
			this.externalBlocks.has(agent.pane_id) ||
			this.externalBlocks.has(agent.terminal_id)
		)
			return Promise.reject(
				new Error("External Rex terminals do not support Pi messages"),
			);
		return sendPeerMessage(this.peer, agent, message);
	}

	commands(agent: PaneInfo) {
		return sendPeerCommands(this.peer, agent);
	}

	replyExtension(agent: PaneInfo, reply: ExtensionReply) {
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

	private async buildPane(
		sessionId: string,
		block: RexBlockSummary,
		binding: RexBlockBinding | undefined,
		signal?: AbortSignal,
		requireStatus = true,
	): Promise<PaneInfo> {
		let agentStatus: AgentStatus = "unknown";
		let cwd: string | undefined;
		if (binding) {
			const [statusResult, pwdResult] = await Promise.allSettled([
				rexBlockCall(sessionId, block.block_id, "program_status", undefined, {
					timeoutMs: 5_000,
					...(signal ? { signal } : {}),
				}),
				rexBlockCall(sessionId, block.block_id, "pwd", undefined, {
					timeoutMs: 5_000,
					...(signal ? { signal } : {}),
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
			agent: binding ? "pi" : (this.externalBlocks.get(block.block_id) ?? null),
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

	async snapshot(
		signal?: AbortSignal,
		watched?: ReadonlySet<string>,
	): Promise<SessionSnapshot> {
		const hostId = await this.ensureHostId(signal);
		const [bindings, sessions] = await Promise.all([
			readAllRexBlockBindings(hostId),
			rexSessionList(signal),
		]);
		const views = await Promise.all(
			sessions.map(async (session) => {
				try {
					return await rexSessionView(session.session_id, signal);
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
						if (watched?.has(block.block_id) && !bindings.has(block.block_id)) {
							paneTasks.push(
								(async () => {
									const state = await rexBlockCall(
										view.session_id,
										block.block_id,
										"process",
										undefined,
										{ timeoutMs: 5000, ...(signal ? { signal } : {}) },
									).catch((error) => {
										if (
											error instanceof RexError &&
											(error.kind === "not_found" ||
												error.kind === "session_not_found")
										)
											return undefined;
										throw error;
									});
									if (!state || (!state["child"] && state["last_exit"] != null))
										return undefined;
									return this.buildPane(
										view.session_id,
										{ ...block, window_id: win.window_id },
										undefined,
										signal,
									);
								})(),
							);
							continue;
						}
						paneTasks.push(
							this.buildPane(
								view.session_id,
								{ ...block, window_id: win.window_id },
								bindings.get(block.block_id),
								signal,
								watched?.has(block.block_id) ?? false,
							),
						);
					}
				}
			}
		}
		const panes = (await Promise.all(paneTasks)).filter(
			(pane) => pane !== undefined,
		);
		return {
			panes,
			agents: panes.filter((pane) => pane.agent === "pi"),
			tabs,
			workspaces,
		};
	}

	async getAgent(target: string, signal?: AbortSignal): Promise<PaneInfo> {
		const hostId = await this.ensureHostId(signal);
		if (isRexBlockId(target)) {
			const sessionId = await rexResolveBlockSession(target, signal);
			if (!sessionId)
				throw new RexError(
					`No live Rex block matches ${JSON.stringify(target)}`,
					"not_found",
				);
			const [view, binding] = await Promise.all([
				rexSessionView(sessionId, signal),
				readRexBlockBinding(target, hostId),
			]);
			const located = findBlockInView(view, target);
			let block = located?.block;
			if (!block) {
				const blocks = await rexSessionListBlocks(sessionId, signal);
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
			return this.buildPane(sessionId, block, binding, signal);
		}
		const snapshot = await this.snapshot(signal);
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

	private async getPeerTerminal(blockId: string) {
		if (!isRexBlockId(blockId))
			throw new Error("Use an exact Rex block ID from this machine");
		const hostId = await this.ensureHostId();
		const sessionId = await rexResolveBlockSession(blockId);
		if (!sessionId)
			throw new RexError(
				`No live Rex block matches ${JSON.stringify(blockId)}`,
				"not_found",
			);
		const binding = await readRexBlockBinding(blockId, hostId);
		return {
			pane_id: blockId,
			terminal_id: blockId,
			agent: binding ? "pi" : (this.externalBlocks.get(blockId) ?? null),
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

	currentPane(signal?: AbortSignal): Promise<PaneInfo> {
		return this.getAgent(this.controllerBlockId, signal);
	}

	async readTerminal(
		blockId: string,
		lines: number,
		signal?: AbortSignal,
	): Promise<{ text: string; truncated: boolean }> {
		const sessionId = await rexResolveBlockSession(blockId, signal);
		if (!sessionId)
			throw new RexError(
				`No live Rex block matches ${JSON.stringify(blockId)}`,
				"not_found",
			);
		const raw = await rexCapture(sessionId, blockId, {
			timeoutMs: 10_000,
			...(signal ? { signal } : {}),
		});
		if (lines <= 0) return { text: raw, truncated: false };
		const allLines = raw.split(/\r?\n/);
		if (allLines.length <= lines) return { text: raw, truncated: false };
		return {
			text: allLines.slice(-lines).join("\n"),
			truncated: true,
		};
	}

	async focusBlock(sessionId: string, blockId: string): Promise<void> {
		await rexApiCall(
			"session.focus_block",
			{ session_id: sessionId, block_id: blockId },
			{ sessionId, timeoutMs: 5_000 },
		);
	}

	async closeTerminal(blockId: string, signal?: AbortSignal): Promise<void> {
		const sessionId = await rexResolveBlockSession(blockId, signal);
		if (sessionId) await rexCloseBlock(sessionId, blockId, signal);
		owned.delete(blockId);
		this.externalBlocks.delete(blockId);
	}

	async destroySession(
		sessionId: string,
		blockId?: string,
		signal?: AbortSignal,
	): Promise<void> {
		await rexDestroySession(sessionId, signal);
		if (blockId) {
			owned.delete(blockId);
			this.externalBlocks.delete(blockId);
		}
	}

	async startAgent(
		params: StartAgentParams,
		cwd: string,
		args: string[],
		signal?: AbortSignal,
		external?: ResolvedHarness,
	): Promise<StartedAgent> {
		signal?.throwIfAborted();
		const placement = params.placement ?? "terminal";
		if (placement !== "new_tab" && placement !== "terminal")
			throw new UnstartedAgentLaunchError(
				"Choose terminal or new_tab placement for Rex",
			);
		const hostId = await this.ensureHostId(signal);
		const harness = external ?? {
			kind: "pi" as const,
			command: [await piExecutable(cwd), ...args],
		};
		signal?.throwIfAborted();
		const blockNode = {
			block: {
				flavor: REX_SHELL_FLAVOR,
				label: params.name,
				options: {
					// The terminal flavor is the PTY. A login shell's interactive startup can prompt before Pi.
					shell: "none",
					command: harness.command,
					cwd,
					// Rex persists block options. Never copy the controller environment.
					env: {
						PATH: process.env["PATH"],
						SHEPHERDR_STOP_PREFIX: external?.stopPrefix ?? null,
						HC_TERMINAL_SOCKET: null,
						HC_TERMINAL_ID: null,
					},
					size: { columns: 120, rows: 40 },
					exit: { on_completion: false },
				},
			},
		};
		const { sessionId, blockId } = await this.enqueueAgentsPlacement(
			async () => {
				this.lifetime.signal.throwIfAborted();
				const placed = await this.placeWorker(blockNode, params, signal);
				if (!params.outliveParent) owned.add(placed.blockId);
				return placed;
			},
		);
		const cleanup = { id: blockId, sessionId };
		try {
			signal?.throwIfAborted();
			if (harness.kind !== "pi") this.externalBlocks.set(blockId, harness.kind);
			const agent = await this.waitReady(
				blockId,
				sessionId,
				hostId,
				signal,
				harness.kind,
			);
			signal?.throwIfAborted();
			return { agent: { ...agent, cwd }, id: blockId, cleanup };
		} catch (error) {
			return rollbackCreatedLocation(this, cleanup, error);
		}
	}

	private enqueueAgentsPlacement<T>(task: () => Promise<T>): Promise<T> {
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
		const sessionId = await rexResolveBlockSession(
			this.controllerBlockId,
			signal,
		);
		if (!sessionId) {
			throw new RexError(
				"REX_BLOCK (" +
					this.controllerBlockId +
					") is not a live block on the local Rex server",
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
		const windowId = findBlockInView(view, this.controllerBlockId)?.windowId;
		const existing = view.windows?.find((win) => win.window_id === windowId);
		if (!existing)
			throw new UnstartedAgentLaunchError(
				"Cannot locate the controller’s Rex tab",
			);
		if (existing.tiled_zoomed_block_id) {
			await rexApiCall(
				"session.zoom_block",
				{
					session_id: sessionId,
					window_id: existing.window_id,
					zoom: false,
				},
				{ sessionId, timeoutMs: 10_000, ...(signal ? { signal } : {}) },
			);
		}
		const anchor = largestBlock(existing.tiled_blocks);
		if (!anchor) {
			throw new Error("The controller’s Rex tab has no tiled pane to split.");
		}
		const width = anchor.rect[2];
		const height = anchor.rect[3];
		const result = await rexApiCall(
			"session.new_split",
			{
				session_id: sessionId,
				anchor_id: anchor.block_id,
				direction: width >= height ? "horizontal" : "vertical",
				side: "after",
				ratio: 0.5,
				focus: false,
				layout: blockNode,
			},
			{ sessionId, timeoutMs: 10_000 },
		);
		const ids = extractBlockIds(result);
		if (ids.length === 0) {
			throw new Error(
				"Rex launch returned no block ID; inspect the controller’s tab before retrying",
			);
		}
		return { sessionId, blockId: ids[0]! };
	}

	private async waitExternal(
		blockId: string,
		sessionId: string,
		harness: HarnessKind,
		signal?: AbortSignal,
	): Promise<PaneInfo> {
		const deadline = Date.now() + 30_000;
		while (Date.now() < deadline) {
			signal?.throwIfAborted();
			const process = await rexBlockCall(
				sessionId,
				blockId,
				"process",
				undefined,
				{ timeoutMs: 5_000, ...(signal ? { signal } : {}) },
			).catch(() => undefined);
			if (process?.["last_exit"] != null) {
				throw new Error(
					"Rex block " + blockId + " exited before " + harness + " was ready",
				);
			}
			if (process?.["child"]) {
				return {
					pane_id: blockId,
					terminal_id: blockId,
					workspace_id: sessionId,
					agent: harness,
					agent_status: "unknown",
					worker: true,
					interactive_ready: false,
					launch_pending: false,
				};
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		throw new Error(
			"Timed out waiting for " + harness + " in Rex block " + blockId,
		);
	}

	private async waitReady(
		blockId: string,
		sessionId: string,
		hostId: string,
		signal?: AbortSignal,
		harness: HarnessKind = "pi",
	): Promise<PaneInfo> {
		if (harness !== "pi")
			return this.waitExternal(blockId, sessionId, harness, signal);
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
					const pane = await this.getAgent(blockId, abort.signal);
					succeed(pane);
					return;
				} while (recheck && !settled && !abort.signal.aborted);
			} catch (error) {
				if (error instanceof RexError && error.kind === "not_found") {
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

	async subscribe(
		targets: Iterable<string> | ReadonlySet<string>,
		onChange: () => void,
		onDisconnect: (error?: Error) => void,
		signal?: AbortSignal,
		options?: { exitOnly?: boolean },
	): Promise<() => void> {
		let closed = false;
		const watched = targets instanceof Set ? targets : new Set(targets);
		const exitOnly = options?.exitOnly === true;
		const shouldNotify = (event: RexEventEnvelope): boolean => {
			if (IGNORED_SESSION_EVENTS.has(event.type)) return false;
			if (event.type === "block_event") {
				return Boolean(
					event.blockId &&
					watched.has(event.blockId) &&
					event.name &&
					(exitOnly
						? event.name === "child_exited"
						: RELEVANT_BLOCK_EVENTS.has(event.name)),
				);
			}
			if (event.type === "block_closed" || event.type === "block_owner_changed")
				return Boolean(event.blockId && watched.has(event.blockId));
			return !exitOnly;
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
}

export type BackendConnection = CoreConnection | RexConnection;

export function isRexConnection(
	client: BackendConnection,
): client is RexConnection {
	return client instanceof RexConnection;
}

function largestBlock(
	blocks: Array<{ block_id: string; rect: [number, number, number, number] }>,
) {
	return blocks.reduce<(typeof blocks)[number] | undefined>((best, block) => {
		if (!best) return block;
		return block.rect[2] * block.rect[3] > best.rect[2] * best.rect[3]
			? block
			: best;
	}, undefined);
}
