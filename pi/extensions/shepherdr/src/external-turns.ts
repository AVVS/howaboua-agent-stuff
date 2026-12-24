import { createHash, randomBytes } from "node:crypto";
import { existsSync, watch, type FSWatcher } from "node:fs";
import {
	mkdir,
	readFile,
	readdir,
	rename,
	unlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	externalAssignments,
	type ExternalAssignment,
	type ExternalBackend,
	type ExternalHarness,
	type ExternalProcessIdentity,
} from "./agy-board.js";
import { emptyAgyPrompt } from "./agy-ready.js";
import { readTerminal } from "./core/agents.js";
import { object } from "./core/protocol.js";
import { sendPolicyMessage } from "./delivery.js";
import { probeExternalProcess } from "./external-exit.js";
import type { AgentFleet } from "./fleet/index.js";
import { sourceAttributes, xml } from "./messages/attribution.js";
import { MAX_PEER_FRAME_BYTES } from "./remote/shepherdr-peer.mjs";
import { isRexConnection, type BackendConnection } from "./rex/backend.js";
import { rexBlockCall, rexResolveBlockSession } from "./rex/cli.js";
import { controllerTerminalId, isRexSelected } from "./rex/env.js";

const TYPE = "shepherdr-external-turn";
const SUPPRESSED_TYPE = "shepherdr-external-turn-suppressed";
export const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const monitors = new WeakMap<ExtensionAPI, () => void>();

function directory(ctx: ExtensionContext) {
	const session = createHash("sha256")
		.update(ctx.sessionManager.getSessionId())
		.digest("hex");
	return join(getAgentDir(), "shepherdr", "turns", session);
}

export function stopPrefix(ctx: ExtensionContext, id: string) {
	return join(directory(ctx), id);
}

export function isPositiveSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function readExternalProcessIdentity(
	client: BackendConnection,
	target: string,
	signal?: AbortSignal,
): Promise<ExternalProcessIdentity> {
	const probe = await probeExternalProcess(client, target, signal);
	if (probe.status === "unknown" && probe.error) throw probe.error;
	if (
		probe.status !== "live" ||
		(!isRexConnection(client) && probe.identity.createdMs === undefined)
	)
		throw new Error("Worker launch identity unavailable");
	return probe.identity;
}

export async function verifyExternalProcessIdentity(
	client: BackendConnection,
	hostId: string,
	target: string,
	assignment: ExternalAssignment,
	signal?: AbortSignal,
): Promise<boolean> {
	if (!isPositiveSafeInt(assignment.pid)) return false;
	if (!isRexConnection(client) && !isNonNegativeSafeInt(assignment.createdMs))
		return false;
	try {
		const probe = await probeExternalProcess(client, target, signal, hostId);
		if (probe.status !== "live" || probe.identity.pid !== assignment.pid)
			return false;
		return (
			isRexConnection(client) ||
			probe.identity.createdMs === assignment.createdMs
		);
	} catch {
		if (signal?.aborted) throw signal.reason;
		return false;
	}
}

export async function writeExternalPeerDescriptor(
	prefix: string,
	stopId: string,
	contextPath: string,
): Promise<() => Promise<void>> {
	const dir = dirname(prefix);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const path = `${prefix}.peer.json`;
	const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
	await writeFile(tmp, JSON.stringify({ protocol: 1, contextPath, stopId }), {
		flag: "wx",
		mode: 0o600,
	});
	try {
		await rename(tmp, path);
	} catch (error) {
		await unlink(tmp).catch(() => undefined);
		throw error;
	}
	return async () => {
		try {
			const current: unknown = JSON.parse(await readFile(path, "utf8"));
			if (
				current &&
				typeof current === "object" &&
				"protocol" in current &&
				current.protocol === 1 &&
				"stopId" in current &&
				current.stopId === stopId &&
				"contextPath" in current &&
				current.contextPath === contextPath
			)
				await unlink(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	};
}

export function findDirectAssignment(
	ctx: ExtensionContext,
	backend: ExternalBackend,
	machine: string,
	stopId: string,
): { terminal: string; assignment: ExternalAssignment } | undefined {
	const matches = [...externalAssignments(ctx, backend, machine)].filter(
		([, a]) => a.direct === true && a.stopId === stopId,
	);
	if (matches.length > 1) throw new Error("Ambiguous external worker stopId");
	const found = matches[0];
	return found ? { terminal: found[0], assignment: found[1] } : undefined;
}

export function sameAssignment(
	a: { terminal: string; assignment: ExternalAssignment },
	b: { terminal: string; assignment: ExternalAssignment } | undefined,
): boolean {
	return (
		b !== undefined &&
		a.terminal === b.terminal &&
		a.assignment.stopId === b.assignment.stopId &&
		a.assignment.name === b.assignment.name &&
		a.assignment.harness === b.assignment.harness &&
		a.assignment.pid === b.assignment.pid &&
		a.assignment.createdMs === b.assignment.createdMs &&
		a.assignment.thread === b.assignment.thread
	);
}

export async function authenticateDirectCaller(
	ctx: ExtensionContext,
	fleet: AgentFleet,
	stopId: string,
	signal?: AbortSignal,
): Promise<{
	backend: ExternalBackend;
	machine: string;
	client: BackendConnection;
	parentSessionId: string;
	caller: { terminal: string; assignment: ExternalAssignment };
	assertCaller: () => void;
}> {
	const backend: ExternalBackend = isRexSelected() ? "rex" : "core";
	const machine = fleet.localMachine();
	const client = fleet.connected().client;
	const parentSessionId = ctx.sessionManager.getSessionId();
	const caller = findDirectAssignment(ctx, backend, machine, stopId);
	if (!caller)
		throw new Error("External worker is not active on this session branch");
	if (
		!(await verifyExternalProcessIdentity(
			client,
			machine,
			caller.terminal,
			caller.assignment,
			signal,
		))
	)
		throw new Error("External worker failed live backend verification");
	const assertCaller = () => {
		if (
			ctx.sessionManager.getSessionId() !== parentSessionId ||
			!sameAssignment(
				caller,
				findDirectAssignment(ctx, backend, machine, stopId),
			)
		)
			throw new Error("Parent session branch changed; retry after it settles");
	};
	assertCaller();
	return { backend, machine, client, parentSessionId, caller, assertCaller };
}

export async function handleExternalPeerRequest(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	fleet: AgentFleet,
	isRunning: () => boolean,
	request: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<unknown> {
	const operation = request["operation"];
	const stopId = request["stopId"];
	if (typeof stopId !== "string" || !UUID_RE.test(stopId))
		throw new Error("Invalid external worker stopId");

	const { backend, machine, client, parentSessionId, caller, assertCaller } =
		await authenticateDirectCaller(ctx, fleet, stopId, signal);
	const parentTerminal = controllerTerminalId();

	const verifySiblings = async (target?: string) => {
		const candidates = [...externalAssignments(ctx, backend, machine)].flatMap(
			([terminal, assignment]) =>
				assignment.direct === true &&
				assignment.stopId &&
				assignment.stopId !== stopId &&
				(target === undefined ||
					target === terminal ||
					target === assignment.name) &&
				terminal !== caller.terminal
					? [{ terminal, assignment }]
					: [],
		);
		const checked = await Promise.all(
			candidates.map(async (entry) =>
				(await verifyExternalProcessIdentity(
					client,
					machine,
					entry.terminal,
					entry.assignment,
					signal,
				))
					? entry
					: undefined,
			),
		);
		assertCaller();
		return checked.filter((entry) => {
			if (!entry) return false;
			return sameAssignment(
				entry,
				findDirectAssignment(ctx, backend, machine, entry.assignment.stopId!),
			);
		}) as Array<{ terminal: string; assignment: ExternalAssignment }>;
	};

	const parentName = pi.getSessionName()?.trim() || undefined;
	if (operation === "external-peers") {
		const siblings = await verifySiblings();
		return {
			ok: true,
			scope: "parent",
			self: {
				target: caller.terminal,
				harness: caller.assignment.harness,
				name: caller.assignment.name,
				...(caller.assignment.thread !== undefined
					? { thread: caller.assignment.thread }
					: {}),
			},
			peers: [
				{
					role: "parent",
					kind: "pi",
					target: "parent",
					sessionId: parentSessionId,
					...(parentTerminal ? { terminal: parentTerminal } : {}),
					...(parentName ? { name: parentName } : {}),
				},
				...siblings.map(({ terminal, assignment }) => ({
					role: "sibling",
					kind: "external",
					harness: assignment.harness,
					target: terminal,
					name: assignment.name,
				})),
			],
		};
	}

	const target = request["target"];
	const message = request["message"];
	if (typeof target !== "string" || !target.trim())
		throw new Error("Target is required");
	if (
		typeof message !== "string" ||
		!message.trim() ||
		Buffer.byteLength(message) > MAX_PEER_FRAME_BYTES
	)
		throw new Error("Message must be non-empty and within size limits");
	if (message.trimStart().startsWith("/"))
		throw new Error("Leading / commands are not permitted");

	const deliverToParent = () => {
		assertCaller();
		if (!ctx.isIdle() && !isRunning())
			throw new Error("Parent is changing context; retry after it settles");
		const attributes = sourceAttributes({
			kind: "message",
			harness: caller.assignment.harness,
			name: caller.assignment.name,
			terminal: caller.terminal,
			...(caller.assignment.thread !== undefined
				? { thread: caller.assignment.thread }
				: {}),
		});
		sendPolicyMessage(
			pi,
			{
				customType: "herdr-agent-message",
				content: `<herdr_sender ${attributes} />\n${message}`,
				display: true,
			},
			{ triggerTurn: true, deliverAs: "steer" },
		);
		return {
			ok: true,
			kind: "pi",
			target: "parent",
			sessionId: parentSessionId,
			status: "accepted",
			delivered: true,
		};
	};

	// Reserve literal "parent" and fast-path without scanning siblings.
	if (target === "parent") return deliverToParent();

	if (target === caller.terminal || target === caller.assignment.name)
		throw new Error("Refusing to send a message to self");

	const siblings = await verifySiblings(target);
	const matches: Array<
		| { kind: "pi" }
		| {
				kind: "external";
				entry: { terminal: string; assignment: ExternalAssignment };
		  }
	> = [];
	if (
		target === `/${parentSessionId}` ||
		(parentTerminal !== undefined && target === parentTerminal) ||
		(parentName !== undefined && target === parentName)
	)
		matches.push({ kind: "pi" });
	for (const entry of siblings) {
		if (target === entry.terminal || target === entry.assignment.name)
			matches.push({ kind: "external", entry });
	}
	if (matches.length === 0)
		throw new Error(`No verified parent-scoped peer matches ${target}`);
	if (matches.length > 1)
		throw new Error(
			`Target ${target} is ambiguous; use an exact terminal ID or parent`,
		);

	const selected = matches[0]!;
	if (selected.kind === "pi") return deliverToParent();

	const { terminal, assignment } = selected.entry;
	const assertBoth = () => {
		assertCaller();
		if (
			!sameAssignment(
				selected.entry,
				findDirectAssignment(ctx, backend, machine, assignment.stopId!),
			)
		)
			throw new Error(
				"Target worker is no longer active on this session branch",
			);
	};
	const status = await sendExternalNotice(
		ctx,
		client,
		terminal,
		assignment.harness,
		assignment.stopId!,
		message,
		signal ?? new AbortController().signal,
		{
			sender: {
				from: caller.assignment.name,
				harness: caller.assignment.harness,
				terminal: caller.terminal,
				parent: `/${parentSessionId}`,
				...(caller.assignment.thread !== undefined
					? { thread: caller.assignment.thread }
					: {}),
			},
			beforePublish: assertBoth,
		},
	);
	return {
		ok: true,
		kind: "external",
		target: terminal,
		name: assignment.name,
		harness: assignment.harness,
		status,
		delivered: false,
	};
}

const waking = new Set<string>();

export async function sendExternalNotice(
	ctx: ExtensionContext,
	client: BackendConnection,
	target: string,
	harness: ExternalHarness,
	id: string,
	message: string,
	signal: AbortSignal,
	options?: {
		sender?: Record<string, string | undefined>;
		beforePublish?: () => void;
		onPublished?: () => void;
	},
) {
	const session = isRexConnection(client)
		? await rexResolveBlockSession(target, signal)
		: undefined;
	if (isRexConnection(client)) {
		if (!session) throw new Error("Worker pane not found");
		const process = await rexBlockCall(session, target, "process", undefined, {
			signal,
		});
		if (!process["child"] || process["last_exit"] != null)
			throw new Error("Worker process is not running");
	} else {
		const terminal = object(
			await client.core.request(
				"terminal.get",
				{ terminal: target },
				{ signal },
			),
		);
		if (terminal["state"] !== "live")
			throw new Error("Worker terminal is not live");
	}
	options?.beforePublish?.();
	const file =
		stopPrefix(ctx, id) + ".notice-" + Date.now() + "-" + crypto.randomUUID();
	const tmp = file + ".tmp";
	const sender = sourceAttributes(
		options?.sender ?? {
			from: "/" + ctx.sessionManager.getSessionId(),
		},
	);
	await writeFile(
		tmp,
		"<herdr_agent_update " +
			sender +
			">\n" +
			xml(message) +
			"\n</herdr_agent_update>",
		{ flag: "wx", mode: 0o600 },
	);
	try {
		options?.beforePublish?.();
		await rename(tmp, file);
		options?.onPublished?.();
	} catch (error) {
		await unlink(tmp).catch(() => undefined);
		throw error;
	}
	if (!latestExternalTurn(ctx, id) || waking.has(id)) return "queued";
	waking.add(id);
	try {
		// Only a known empty composer may receive a kickoff. The update itself stays in the hook inbox.
		const { text: screen } = await readTerminal(client, target, 0);
		const idle =
			harness === "agy"
				? emptyAgyPrompt(screen.trimEnd())
				: /\n─+\n❯[ \u00a0]*\n─+\n(?:[^\n]*\n)?(?:[ \t]*⏵⏵ auto mode on(?: \(shift\+tab to cycle\)(?: · ← for[^\n]*)?)?|[^\n]*(?:shift\+tab to cycle\)|\? for shortcuts))\s*$/.test(
						screen,
					);
		if (!idle || !existsSync(file)) return "queued";
		try {
			options?.beforePublish?.();
		} catch {
			return "queued";
		}
		const kickoff = "Process the pending Shepherdr update.";
		if (session)
			await rexBlockCall(
				session,
				target,
				"write",
				{ data: kickoff + "\r" },
				{ signal },
			);
		else if (!isRexConnection(client))
			await client.core.request(
				"terminal.send",
				{ terminal: target, text: kickoff },
				{ signal },
			);
		return "wake_sent";
	} catch (error) {
		throw new Error(
			"Notice queued; wake unconfirmed. Inspect the worker before retrying.",
			{ cause: error },
		);
	} finally {
		waking.delete(id);
	}
}

export function reconcileExternalTurns(pi: ExtensionAPI) {
	monitors.get(pi)?.();
}

export function latestExternalTurn(ctx: ExtensionContext, stopId: string) {
	for (const entry of ctx.sessionManager.getBranch().reverse()) {
		if (entry.type === "custom_message" && entry.customType === TYPE) {
			const details = entry.details;
			if (
				details &&
				typeof details === "object" &&
				"file" in details &&
				typeof details.file === "string" &&
				details.file.startsWith(stopId + ".")
			)
				return entry.content;
			continue;
		}
		if (entry.type === "custom" && entry.customType === SUPPRESSED_TYPE) {
			const data: unknown = entry.data;
			if (
				data &&
				typeof data === "object" &&
				"file" in data &&
				typeof data.file === "string" &&
				data.file.startsWith(stopId + ".") &&
				"content" in data &&
				typeof data.content === "string"
			)
				return data.content;
		}
	}
	return undefined;
}

function seenExternalFiles(ctx: ExtensionContext): Set<unknown> {
	return new Set(
		ctx.sessionManager.getBranch().flatMap((entry) => {
			if (
				entry.type === "custom_message" &&
				entry.customType === TYPE &&
				entry.details &&
				typeof entry.details === "object" &&
				"file" in entry.details
			)
				return [entry.details.file];
			if (
				entry.type === "custom" &&
				entry.customType === SUPPRESSED_TYPE &&
				entry.data &&
				typeof entry.data === "object" &&
				"file" in entry.data
			)
				return [entry.data.file];
			return [];
		}),
	);
}

export function registerExternalTurns(pi: ExtensionAPI, fleet: AgentFleet) {
	let watcher: FSWatcher | undefined;
	function close() {
		watcher?.close();
		watcher = undefined;
		monitors.delete(pi);
	}
	pi.on("session_shutdown", close);
	pi.on("session_tree", () => reconcileExternalTurns(pi));
	pi.on("resources_discover", async (_event, ctx) => {
		close();
		const dir = directory(ctx);
		const pending = new Set<string>();
		const unlinking = new Set<string>();
		const warn = (error: unknown) =>
			ctx.ui.notify(
				"External worker notifications: " + String(error),
				"warning",
			);
		const removeProcessed = (file: string) => {
			if (unlinking.has(file)) return;
			unlinking.add(file);
			pending.add(file);
			void unlink(join(dir, file))
				.catch(() => {})
				.finally(() => {
					unlinking.delete(file);
					pending.delete(file);
				});
		};
		const stopFile = /^[0-9a-f-]{36}\.([A-Za-z0-9]{8}|[a-f0-9-]{36})$/;
		async function drain() {
			const files = (await readdir(dir)).filter((file) => stopFile.test(file));
			if (
				!files.length ||
				monitors.get(pi) !== refresh ||
				dir !== directory(ctx)
			)
				return;
			const assignments = externalAssignments(
				ctx,
				isRexSelected() ? "rex" : "core",
				fleet.localMachine(),
			);
			const seen = seenExternalFiles(ctx);
			for (const file of files) {
				if (seen.has(file)) {
					removeProcessed(file);
					continue;
				}
				if (pending.has(file)) continue;
				const match = [...assignments].find(
					([, a]) => a.stopId === file.slice(0, 36),
				);
				if (!match) continue;
				const [target, assignment] = match;
				const reply = await readFile(join(dir, file), "utf8").catch(
					(error: NodeJS.ErrnoException) => {
						if (error.code !== "ENOENT") throw error;
					},
				);
				const current = externalAssignments(
					ctx,
					isRexSelected() ? "rex" : "core",
					fleet.localMachine(),
				).get(target);
				if (
					reply === undefined ||
					pending.has(file) ||
					monitors.get(pi) !== refresh ||
					dir !== directory(ctx) ||
					!current ||
					current.stopId !== assignment.stopId
				)
					continue;
				// Recheck synchronously after readFile so concurrent drains never double-record or replay.
				if (seenExternalFiles(ctx).has(file)) {
					removeProcessed(file);
					continue;
				}
				const attributes = sourceAttributes({
					harness: assignment.harness,
					name: assignment.name,
					terminal: target,
					thread: assignment.thread,
				});
				const content = reply
					? "<herdr_agent_result " +
						attributes +
						">\n" +
						xml(reply) +
						"\n</herdr_agent_result>"
					: "<herdr_agent_stopped " +
						attributes +
						" /> No final reply captured. Inspect the terminal or assignment thread.";
				if (current.direct && current.watched === false) {
					pending.add(file);
					pi.appendEntry(SUPPRESSED_TYPE, {
						file,
						target,
						stopId: current.stopId,
						content,
					});
					removeProcessed(file);
					continue;
				}
				pending.add(file);
				sendPolicyMessage(
					pi,
					{
						customType: TYPE,
						display: true,
						details: { file, target },
						content,
					},
					{ deliverAs: "steer", triggerTurn: true },
				);
			}
		}
		const refresh = () => {
			void drain().catch(warn);
		};
		try {
			await mkdir(dir, { recursive: true, mode: 0o700 });
			watcher = watch(dir, { persistent: false }, (_event, file) => {
				if (!file || stopFile.test(file)) refresh();
			});
			watcher.on("error", warn);
			monitors.set(pi, refresh);
			refresh();
		} catch (error) {
			warn(error);
		}
	});
	pi.on("agent_end", () => reconcileExternalTurns(pi));
}
