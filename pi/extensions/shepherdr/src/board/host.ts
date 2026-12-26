import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	normalizeServerUrl,
	resolveCommsClientConnection,
} from "@howaboua/agent-comms-core";
import type { BoardRuntime } from "@howaboua/pi-agent-comms/runtime";
import { sessionPath } from "../core/agents.js";
import { requirePiPeer } from "../backend.js";
import type { AgentFleet, ConnectedMachine } from "../fleet/index.js";
import { boardMigrationWarning } from "../messages/guidance.js";
import {
	requestContext,
	sessionContextPath,
} from "../remote/shepherdr-context.mjs";
import { discoverBoard } from "./discovery.js";
import { BoardMembership } from "./membership.js";
import {
	binding,
	children,
	parseBinding,
	saveBinding,
	saveChild,
} from "./records.js";
import { registerSwarm } from "./swarm.js";
import type { ExternalSwarmBridge } from "./swarm-dashboard.js";

/** Private fleet adapter: spawning and attachment policy never enters the shared engine. */
export class AgentBoard {
	readonly membership: BoardMembership;
	private readonly pi: ExtensionAPI;
	private runtime: BoardRuntime | undefined;
	private activeSwarm: ReturnType<typeof registerSwarm>;
	private externalSwarmBridge: ExternalSwarmBridge | undefined;
	private failure: Error | undefined;
	private context: ExtensionContext | undefined;
	private constructor(pi: ExtensionAPI, fleet: AgentFleet) {
		this.pi = pi;
		this.membership = new BoardMembership(
			pi,
			(ctx, request) => this.owner().toOwner(ctx, request),
			() => this.owner().active,
			(ctx) => this.binding(ctx),
		);
		const warned = new Set<string>();
		pi.on("session_start", (_event, ctx) => {
			this.context = ctx;
			const sessionId = ctx.sessionManager.getSessionId();
			if (this.failure) ctx.ui.notify(this.failure.message, "error");
			if (this.runtime || warned.has(sessionId)) return;
			try {
				if (binding(ctx).enabled) {
					warned.add(sessionId);
					ctx.ui.notify(boardMigrationWarning(), "warning");
				}
			} catch (error) {
				ctx.ui.notify(
					`Could not restore saved board settings: ${String(error)}`,
					"error",
				);
			}
		});
		pi.on("session_shutdown", () => {
			this.context = undefined;
		});
		discoverBoard(
			pi,
			(runtime) => {
				runtime.attach({
					request: requestContext,
					commitDirectory: (own, directory, caller, request) =>
						this.membership.commitDirectory(own, directory, caller, request),
					routeNotice: async (ctx, request, signal) => {
						const next = request.route?.[0] ?? request.sessionId;
						const child = children(ctx).find(
							(entry) => entry.binding.sessionId === next,
						);
						if (!child) return false;
						return requirePiPeer(
							fleet.connected(child.machine).client,
						).requestContext(
							sessionContextPath(child.sessionFile),
							{
								...request,
								...(request.route ? { route: request.route.slice(1) } : {}),
							},
							signal,
						);
					},
					propagateEnabled: async (ctx, enabled) => {
						let boardId: string | undefined;
						await Promise.all(
							children(ctx).map(async (child) => {
								try {
									await requirePiPeer(
										fleet.connected(child.machine).client,
									).requestContext(
										sessionContextPath(child.sessionFile),
										{
											operation: "board-enabled",
											boardId: (boardId ??= this.binding(ctx).boardId),
											enabled,
										},
										AbortSignal.timeout(750),
									);
								} catch {
									/* Resumed children reconcile before their next user turn. */
								}
							}),
						);
					},
				});
				this.runtime = runtime;
				this.activeSwarm = registerSwarm(
					pi,
					fleet,
					runtime,
					() => this.externalSwarmBridge,
				);
				this.failure = undefined;
			},
			(error) => {
				this.failure = error;
				this.context?.ui.notify(error.message, "error");
			},
		);
	}
	static create(pi: ExtensionAPI, fleet: AgentFleet) {
		return new AgentBoard(pi, fleet);
	}
	private owner() {
		if (this.failure) throw this.failure;
		if (!this.runtime)
			throw new Error(
				"Shared Board unavailable. Ask the user to load Agent Comms and reload.",
			);
		return this.runtime;
	}
	requireAvailable() {
		this.owner();
	}
	get swarm() {
		return this.activeSwarm;
	}
	setExternalSwarmBridge(bridge: ExternalSwarmBridge | undefined) {
		this.externalSwarmBridge = bridge;
	}
	enabled(ctx: ExtensionContext | undefined) {
		return this.runtime?.enabled(ctx) ?? false;
	}
	serverEnabled(ctx: ExtensionContext) {
		return this.runtime?.mode(ctx) === "server";
	}
	serverConfig(
		ctx: ExtensionContext,
	): { url: string; boardId?: string } | undefined {
		if (!this.serverEnabled(ctx)) return undefined;
		const runtimeWithConfig = this.runtime as
			| (BoardRuntime & {
					serverConfig?: (
						ctx: ExtensionContext,
					) => { url: string; boardId?: string } | undefined;
			  })
			| undefined;
		if (typeof runtimeWithConfig?.serverConfig === "function") {
			return runtimeWithConfig.serverConfig(ctx);
		}
		const connection = readFallbackHubConnection(ctx.sessionManager.getCwd());
		if (!connection) return undefined;
		return {
			url: connection.url,
			...(connection.boardId ? { boardId: connection.boardId } : {}),
		};
	}
	/** In-memory Hub connection including optional Bearer token for Pi controller HTTP/SSE calls only. */
	serverConnection(
		ctx: ExtensionContext,
	): { url: string; token?: string; boardId?: string } | undefined {
		if (!this.serverEnabled(ctx)) return undefined;
		return readFallbackHubConnection(ctx.sessionManager.getCwd());
	}
	binding(ctx: ExtensionContext) {
		const own = binding(ctx);
		// Configuration/defaults belong to the loaded owner, not this protocol reader.
		return own.upstream ? own : { ...own, enabled: this.enabled(ctx) };
	}
	refresh(ctx: ExtensionContext) {
		return this.owner().refresh(ctx);
	}
	execute(ctx: ExtensionContext, input: unknown, requestId: string) {
		return this.owner().execute(ctx, input, requestId);
	}
	handle(ctx: ExtensionContext, value: unknown, signal?: AbortSignal) {
		// Only a missing owner can decline a fresh bind without mutating state.
		if (
			!this.runtime &&
			!this.failure &&
			value &&
			typeof value === "object" &&
			"operation" in value &&
			value.operation === "board-bind"
		)
			return null;
		return this.owner().handle(ctx, value, signal);
	}
	promptCatchup(ctx: ExtensionContext) {
		return (
			this.runtime?.promptCatchup(ctx) ??
			Promise.resolve({ content: "", accepted() {} })
		);
	}
	async prepare(
		ctx: ExtensionContext,
		runtime: ConnectedMachine,
		_name: string,
		args: readonly string[],
	) {
		if (!this.enabled(ctx)) return undefined;
		const own = { ...this.binding(ctx), enabled: true };
		if (
			args.some((arg) =>
				/^(?:--(?:session(?:-id)?|continue|resume|no-session|fork)(?:=|$)|-[cr]$)/.test(
					arg,
				),
			)
		)
			throw new Error(
				"Shared Board needs a fresh saved session. Use send with task for existing agents",
			);
		const file = ctx.sessionManager.getSessionFile();
		if (!file)
			throw new Error(
				"Board child binding requires a saved controller session",
			);
		await runtime.prepareSharing();
		const upstream = runtime.local
			? sessionContextPath(file)
			: requirePiPeer(runtime.client).contextRelayPath();
		// Persist only session identity/routes, never an empty archive or board.
		saveBinding(this.pi, own);
		return {
			accept: async (agent: Parameters<typeof sessionPath>[0]) => {
				const sessionFile = sessionPath(agent);
				if (!sessionFile) throw new Error("Spawned agent has no session path");
				const prepared = { ...own, upstream };
				const result = await requirePiPeer(runtime.client).requestContext(
					sessionContextPath(sessionFile),
					{ operation: "board-bind", binding: prepared },
				);
				if (result === null)
					return {
						warning:
							"Board not shared. Enable Board in Agent Comms on the target",
					};
				const adopted = parseBinding(result);
				if (
					adopted.boardId !== own.boardId ||
					adopted.databasePath !== own.databasePath ||
					adopted.agentName !== `/${adopted.sessionId}` ||
					adopted.parentSessionId !== own.sessionId ||
					adopted.rootSessionId !== own.rootSessionId ||
					adopted.upstream !== upstream ||
					adopted.sessionId === own.sessionId
				)
					throw new Error("Spawned agent did not adopt its board binding");
				if (ctx.sessionManager.getSessionId() !== own.sessionId)
					throw new Error("Controller session changed during board binding");
				await this.owner().toOwner(ctx, {
					operation: "board-register",
					caller: own,
					member: adopted,
				});
				saveChild(this.pi, {
					parentSessionId: own.sessionId,
					binding: adopted,
					machine: runtime.machine,
					sessionFile,
				});
				return { agentName: adopted.agentName };
			},
		};
	}
}

function readJsonObject(path: string): Record<string, unknown> | undefined {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new Error(
			`Malformed Agent Comms config at ${path}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(
			`Invalid Agent Comms config at ${path}: expected a JSON object`,
		);
	}
	return parsed as Record<string, unknown>;
}

function readPiCommsServerConfig(
	path: string,
): { url: string; token?: string; boardId?: string } | undefined {
	const doc = readJsonObject(path);
	const board = doc?.["board"];
	if (!board || typeof board !== "object" || Array.isArray(board))
		return undefined;
	const server = (board as Record<string, unknown>)["server"];
	if (!server || typeof server !== "object" || Array.isArray(server))
		return undefined;
	const record = server as Record<string, unknown>;
	const url = record["url"];
	if (typeof url !== "string" || !url.trim()) return undefined;
	let normalizedUrl: string;
	try {
		normalizedUrl = normalizeServerUrl(url.trim());
	} catch {
		normalizedUrl = url.trim().replace(/\/+$/, "");
	}
	const token = record["token"];
	const boardId = record["boardId"];
	return {
		url: normalizedUrl,
		...(typeof token === "string" && token.trim()
			? { token: token.trim() }
			: {}),
		...(typeof boardId === "string" && boardId.trim()
			? { boardId: boardId.trim() }
			: {}),
	};
}

function readFallbackHubConnection(
	folder: string,
): { url: string; token?: string; boardId?: string } | undefined {
	const folderConfig = readPiCommsServerConfig(
		resolve(folder, ".pi", "pi-agent-comms.json"),
	);
	if (folderConfig) return folderConfig;
	const globalConfig = readPiCommsServerConfig(
		join(getAgentDir(), "pi-agent-comms.json"),
	);
	if (globalConfig) return globalConfig;
	const client = resolveCommsClientConnection();
	if (!client) return undefined;
	return {
		url: client.url,
		...(client.token ? { token: client.token } : {}),
		...(client.boardId ? { boardId: client.boardId } : {}),
	};
}
