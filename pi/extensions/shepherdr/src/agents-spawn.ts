import { fileURLToPath } from "node:url";
import type {
	AgentToolUpdateCallback,
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { prepareAgyPrompt } from "./agy-ready.js";
import {
	resolveHarness,
	resolveRemoteHarness,
	validateRemoteHubConfig,
} from "./harness.js";
import {
	readExternalProcessIdentity,
	reconcileExternalTurns,
	stopPrefix,
	writeExternalPeerDescriptor,
} from "./external-turns.js";
import { prepareExternalAssignment } from "./agy-board.js";
import { nativeAgentName } from "./agent-identity.js";
import {
	type AgentsParams,
	requiredAgentField as required,
	shouldBlockAgentSpawn,
} from "./agents-contract.js";
import {
	dispatchAgentWork,
	reportProgress,
	reserveAgentName,
	settlementResult,
	toolResult,
} from "./agents-work.js";
import type { AgentBoard } from "./board/host.js";
import { sessionPath } from "./core/agents.js";
import type { AgentFleet, ConnectedMachine } from "./fleet/index.js";
import {
	resolvePreparationDirectory,
	rollbackStartedAgent,
	startAgent,
} from "./launch.js";
import { attributeAgentPrompt } from "./messages/attribution.js";
import {
	loadAgentProfiles,
	prepareProfileMessage,
	profileAgentArgs,
} from "./profiles.js";
import { isDispatchRejected } from "./remote/shepherdr-peer.mjs";
import { sessionContextPath } from "./remote/shepherdr-context.mjs";
import { requirePiPeer } from "./backend.js";
import type { SharedAgentContext } from "./shared-context.js";
import { prepareLaunchAncestry } from "./spawn-ancestry.js";
import { prepareSpawnOwnership } from "./spawn-ownership.js";

export async function spawnAgent(
	pi: ExtensionAPI,
	fleet: AgentFleet,
	runtime: ConnectedMachine,
	params: AgentsParams,
	signal: AbortSignal,
	onUpdate: AgentToolUpdateCallback<Record<string, unknown>>,
	sharedContext: SharedAgentContext,
	ctx: ExtensionContext,
	board: AgentBoard,
) {
	const recordSpawn = prepareSpawnOwnership(pi, ctx, runtime);
	const boardThreadId =
		params.board_thread_id === undefined
			? undefined
			: required(params.board_thread_id, "board_thread_id");
	if (boardThreadId !== undefined) {
		await board.execute(
			ctx,
			{
				action: "read",
				thread: boardThreadId,
			},
			crypto.randomUUID(),
		);
	}
	const profiles = await loadAgentProfiles();
	const profileName = required(params.agent_type, "agent_type");
	const profile = profiles.get(profileName);
	if (!profile) {
		throw new Error(
			`unknown agent_type ${JSON.stringify(profileName)}; available: ${[...profiles.keys()].join(", ")}`,
		);
	}
	if (profile.harness === "pi") {
		requirePiPeer(runtime.client);
	}
	const label = required(params.label, "label");
	const reservation = await reserveAgentName(runtime, label, params.name);
	const { name } = reservation;
	try {
		const placement = params.placement ?? "terminal";
		const workspace = params.workspace;
		const startParams = {
			name,
			label,
			placement,
			...(workspace ? { workspace } : {}),
			...(params.cwd ? { cwd: params.cwd } : {}),
		};
		const cwd = await resolvePreparationDirectory(
			startParams,
			runtime.fallbackCwd,
			runtime.resolveDirectory,
		);
		const input = required(params.message, "message");
		const message = await prepareProfileMessage(
			profile,
			{
				cwd,
				message: input,
				...(params.base ? { base: params.base } : {}),
			},
			{ targetLocal: runtime.local },
		);
		const attributedMessage = await attributeAgentPrompt(
			fleet.connected().client,
			ctx.sessionManager.getSessionId(),
			input.startsWith("/") ? input : message,
			"task",
			profile.prompt,
		);
		if (input.startsWith("/") && message !== input)
			attributedMessage.context = [attributedMessage.context, message]
				.filter(Boolean)
				.join("\n\n");
		if (boardThreadId !== undefined)
			attributedMessage.context = [
				attributedMessage.context,
				`Task context: board({action:"read",thread:${JSON.stringify(boardThreadId)}}). Subscribe to the thread to follow replies.`,
				board.swarm?.thread === boardThreadId
					? "Swarm: share decisions and blockers in that thread. Explicit notify wakes idle participants; use it only for needed action."
					: undefined,
			]
				.filter(Boolean)
				.join("\n\n");
		reportProgress(onUpdate, `Spawning ${label}`, {
			machine: runtime.machine,
			name,
			profile: profile.name,
			status: "starting",
		});
		const agentArgs = profileAgentArgs(profile);
		const blocking = shouldBlockAgentSpawn(profile.blocking, params.blocking);
		if (profile.harness !== "pi") {
			const remoteRex = !runtime.local && runtime.client.kind === "rex";
			if (blocking || input.startsWith("/"))
				throw new Error(
					"External workers require a non-blocking task without Pi commands",
				);
			if (!runtime.local && !remoteRex)
				throw new Error(
					"External workers on remote machines are supported on Rex hosts with a reachable Agent Comms Hub only",
				);
			const backend = runtime.client.kind;
			const sessionFile = ctx.sessionManager.getSessionFile();
			let stopId: string | undefined;
			let prefix: string | undefined;
			let peerCliPath: string | undefined;
			let harness: Awaited<ReturnType<typeof resolveHarness>>;
			if (remoteRex) {
				if (!board.serverEnabled(ctx)) {
					throw new Error(
						"Remote external workers require server Board mode with a reachable non-loopback Agent Comms Hub.",
					);
				}
				const hub = validateRemoteHubConfig(board.serverConfig(ctx));
				harness = resolveRemoteHarness(profile, cwd, hub);
			} else {
				stopId = crypto.randomUUID();
				prefix = stopPrefix(ctx, stopId);
				peerCliPath = sessionFile
					? fileURLToPath(new URL("./external-peer-cli.mjs", import.meta.url))
					: undefined;
				harness = await resolveHarness(profile, cwd, prefix, peerCliPath);
			}
			const targetMachineId = runtime.local
				? fleet.localMachine()
				: runtime.machine;
			const assignment = await prepareExternalAssignment(
				pi,
				ctx,
				board,
				name,
				profile.harness,
				backend,
				targetMachineId,
				boardThreadId,
				peerCliPath,
				remoteRex,
			);
			const linked = assignment.thread !== undefined;
			const prompt = [
				profile.prompt &&
					"<initial_worker_profile>\n" +
						profile.prompt +
						"\n</initial_worker_profile>",
				attributedMessage.sender,
				"<herdr_coordination>\n" +
					assignment.instructions +
					"\n</herdr_coordination>",
				"<herdr_agent_task>\n" + message + "\n</herdr_agent_task>",
			]
				.filter(Boolean)
				.join("\n\n");
			if (harness.kind === "agy" && prompt.includes("\x1b"))
				throw new Error(
					"AGY terminal prompts cannot contain escape characters",
				);
			let cleanupPeerDescriptor: (() => Promise<void>) | undefined;
			if (!remoteRex && sessionFile && prefix && stopId) {
				cleanupPeerDescriptor = await writeExternalPeerDescriptor(
					prefix,
					stopId,
					sessionContextPath(sessionFile),
				);
			}
			const started = await startAgent(
				runtime.client,
				startParams,
				runtime.fallbackCwd,
				runtime.resolveDirectory,
				{
					signal,
					external:
						harness.kind === "agy"
							? harness
							: { ...harness, command: [...harness.command, prompt] },
				},
			).catch(async (error: unknown) => {
				await cleanupPeerDescriptor?.().catch(() => undefined);
				throw error;
			});
			let recorded: boolean;
			if (harness.kind === "agy") {
				reportProgress(
					onUpdate,
					linked
						? "Waiting for AGY model and Agent Comms"
						: "Waiting for AGY model",
					{ machine: runtime.machine, target: started.id, status: "starting" },
				);
				const submit = await prepareAgyPrompt(
					runtime.client,
					started,
					harness.model,
					linked,
					signal,
				).catch(async (error: unknown) => {
					await cleanupPeerDescriptor?.().catch(() => undefined);
					return rollbackStartedAgent(runtime.client, started, error);
				});
				const identity = await readExternalProcessIdentity(
					runtime.client,
					started.id,
					signal,
				).catch(async (error: unknown) => {
					if (!sessionFile) return undefined;
					await cleanupPeerDescriptor?.().catch(() => undefined);
					return rollbackStartedAgent(runtime.client, started, error);
				});
				recorded = assignment.record(started.id, stopId, identity);
				if (!recorded) await cleanupPeerDescriptor?.().catch(() => undefined);
				// After submission begins a transport failure cannot prove the task was rejected.
				await submit(prompt).catch((error: unknown) => {
					const threadNote =
						assignment.thread !== undefined
							? ` (Board thread: ${assignment.thread})`
							: "";
					const recordNote = recorded
						? ""
						: " (parent changed; assignment not recorded)";
					throw new Error(
						`AGY submission unconfirmed. Inspect ${started.id}${threadNote} before retrying${recordNote}: ${String(error)}`,
						{ cause: error },
					);
				});
			} else {
				const identity =
					started.processIdentity ??
					(await readExternalProcessIdentity(
						runtime.client,
						started.id,
						signal,
					).catch(() => undefined));
				if (!identity) {
					await cleanupPeerDescriptor?.().catch(() => undefined);
					throw new Error(
						`Claude launched in ${started.id}, but process identity is unavailable; inspect the terminal before retrying`,
					);
				}
				recorded = assignment.record(started.id, stopId, identity);
				if (!recorded) await cleanupPeerDescriptor?.().catch(() => undefined);
				if (recorded && !remoteRex) reconcileExternalTurns(pi);
			}
			return toolResult({
				spawned: true,
				machine: runtime.machine,
				target: started.id,
				name,
				harness: profile.harness,
				status: "launched",
				...(assignment.thread !== undefined
					? { board_thread_id: assignment.thread }
					: {}),
				next: recorded
					? remoteRex
						? "Acceptance unconfirmed. Coordinate via the linked Agent Comms Board thread or read visible/recent terminal output."
						: "Acceptance unconfirmed. Hooks deliver final replies. Send message for direct updates or Board for shared discussion."
					: "Parent changed. No assignment recorded. Inspect the terminal.",
			});
		}
		const relationship = sharedContext.spawns.prepareRelationship(
			ctx,
			runtime,
			agentArgs,
		);
		const sharing =
			profile.shareContext === false
				? undefined
				: await sharedContext.spawns.prepare(ctx, runtime, agentArgs);
		const boardBinding = await board.prepare(ctx, runtime, name, agentArgs);
		if (boardThreadId !== undefined && !boardBinding)
			throw new Error("Enable shared Board before spawning with a thread");
		const started = await startAgent(
			runtime.client,
			startParams,
			runtime.fallbackCwd,
			runtime.resolveDirectory,
			{
				agentArgs,
				signal,
				ancestry: await prepareLaunchAncestry(ctx, fleet, signal),
			},
		);
		let promptSubmissionStarted = false;
		let promptAccepted = false;
		let dispatch;
		let shared: { agentName?: string; warning?: string } | undefined;
		let boardShared: { agentName?: string; warning?: string } | undefined;
		let agentName: string | undefined;
		let relationshipWarning: string | undefined;
		let ownershipWarning: string | undefined;
		try {
			agentName = await nativeAgentName(runtime.client, started.agent, signal);
			relationshipWarning = (await relationship?.accept(started.agent))
				?.warning;
			boardShared = await boardBinding?.accept(started.agent);
			if (boardThreadId !== undefined && !boardShared?.agentName)
				throw new Error(
					"Worker cannot read the thread. Ask the user to enable Board in Agent Comms on the target and reload it",
				);
			shared = await sharing?.accept(started.agent);
			attributedMessage.context += `\n${await sharedContext.peerReplyContext(ctx, runtime, started.agent, signal)}`;
			dispatch = await dispatchAgentWork(
				runtime,
				started.agent,
				message,
				blocking,
				signal,
				onUpdate,
				async () => {
					promptSubmissionStarted = true;
					const receipt = await requirePiPeer(runtime.client).sendMessage(
						started.agent,
						attributedMessage,
					);
					promptAccepted = true;
					if (boardThreadId && boardShared?.agentName)
						board.swarm?.join(boardThreadId, {
							agent: boardShared.agentName,
							name,
							role: profile.name,
							task: input,
							terminal: started.agent.terminal_id,
							machine: runtime.machine,
							sessionFile: sessionPath(started.agent) ?? "",
						});
					try {
						await recordSpawn(started.agent, agentArgs, agentName, startParams);
					} catch {
						ownershipWarning =
							"Submitted. Ownership not saved; no automatic resume. Use the current target. Do not resend";
					}
					return receipt;
				},
				{ expectUserMessage: true },
			);
		} catch (error) {
			if (
				!promptAccepted &&
				(!promptSubmissionStarted || isDispatchRejected(error))
			) {
				return await rollbackStartedAgent(runtime.client, started, error);
			}
			if (!promptAccepted) {
				try {
					await recordSpawn(started.agent, agentArgs, agentName, startParams);
				} catch (ownershipError) {
					throw new AggregateError(
						[error, ownershipError],
						`Worker delivery unconfirmed; ownership not saved. Inspect ${runtime.machine}/${started.id} before resending`,
					);
				}
			}
			throw error;
		}
		return toolResult(
			{
				...(dispatch.command
					? {
							spawned: true,
							commandSubmitted: true,
							machine: runtime.machine,
							target: started.id,
							name,
						}
					: dispatch.settlement
						? {
								spawned: true,
								...settlementResult(runtime.machine, dispatch.settlement),
							}
						: {
								spawned: true,
								machine: runtime.machine,
								target: started.id,
								name,
								status: "working",
								next: "Completion and blockers reported automatically. No polling, timers or wait Promises",
							}),
				agent: agentName,
				...(boardBinding || sharing
					? {
							sharing: {
								board: !!boardShared?.agentName,
								context: !!shared?.agentName,
							},
						}
					: {}),
			},
			[
				dispatch.warning,
				boardShared?.warning,
				shared?.warning,
				relationshipWarning,
				ownershipWarning,
			]
				.filter(Boolean)
				.join("\n") || undefined,
		);
	} finally {
		reservation.release();
	}
}
