import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentProfile } from "./profiles.js";

export type HarnessKind = AgentProfile["harness"];
export type ExternalHarnessKind = Exclude<HarnessKind, "pi">;

export type ResolvedHarness = {
	stopPrefix?: string;
	env?: Record<string, string | null>;
} & (
	| { kind: "agy"; command: string[]; model: string }
	| { kind: "claude"; command: string[] }
);

export interface RemoteHubConfig {
	url: string;
	boardId?: string;
}

function isLoopbackHostname(hostname: string): boolean {
	const raw = hostname.trim().toLowerCase();
	const unbracketed =
		raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
	const normalized = unbracketed.replace(/\.+$/, "");
	return (
		normalized === "localhost" ||
		normalized.endsWith(".localhost") ||
		normalized === "127.0.0.1" ||
		/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized) ||
		normalized === "::1" ||
		normalized === "0.0.0.0" ||
		normalized === "::" ||
		/^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0+:0+|0\.0\.0\.0)$/.test(
			normalized,
		)
	);
}

export function validateRemoteHubConfig(
	config: RemoteHubConfig | undefined,
): RemoteHubConfig {
	if (!config?.url?.trim()) {
		throw new Error(
			"Remote external workers require an Agent Comms Hub server URL. Enable server Board mode and configure a reachable Hub URL (e.g. Tailscale/LAN URL via agent-comms setup or AGENT_COMMS_URL).",
		);
	}
	let parsed: URL;
	try {
		parsed = new URL(config.url.trim());
	} catch {
		throw new Error("Invalid Agent Comms Hub URL for remote worker.");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(
			`Remote Agent Comms Hub URL must use http:// or https:// (got ${parsed.protocol})`,
		);
	}
	if (parsed.username || parsed.password) {
		throw new Error(
			"Remote Agent Comms Hub URL must not contain embedded credentials.",
		);
	}
	if (parsed.search || parsed.hash) {
		throw new Error(
			"Remote Agent Comms Hub URL must not contain query parameters or fragments.",
		);
	}
	if (isLoopbackHostname(parsed.hostname)) {
		throw new Error(
			`Remote external workers cannot reach a loopback Agent Comms Hub URL (${parsed.origin}). Configure a non-loopback Hub URL reachable from the remote host before spawning.`,
		);
	}
	const pathname = parsed.pathname.replace(/\/+$/, "");
	return {
		url: `${parsed.origin}${pathname}`,
		...(config.boardId?.trim() ? { boardId: config.boardId.trim() } : {}),
	};
}

/**
 * Resolve an external harness command for a remote Rex host.
 * Uses bare remote-safe executables (resolved via remote login shell PATH),
 * never embeds local filesystem paths or local hook scripts, and passes only
 * non-secret Hub routing environment variables.
 */
export function resolveRemoteHarness(
	profile: AgentProfile,
	remoteCwd: string,
	hub: RemoteHubConfig,
): ResolvedHarness {
	if (profile.harness === "pi") throw new Error("Expected an external profile");
	const validatedHub = validateRemoteHubConfig(hub);
	const env: Record<string, string | null> = {
		AGENT_COMMS_URL: validatedHub.url,
		// Clear any ambient remote env token so credentials come strictly from matching Hub config.
		AGENT_COMMS_TOKEN: null,
		// Explicit empty string selects the Hub default board without inheriting a mismatched saved boardId.
		AGENT_COMMS_BOARD_ID: validatedHub.boardId ?? "",
		AGENT_COMMS_ARCHIVE: null,
	};
	const { model: id, thinking: level } = profile;
	const explicitCwd = remoteCwd && remoteCwd !== "~" ? remoteCwd : undefined;
	if (profile.harness === "agy") {
		const named = resolveAgyModel(id, level);
		const command = [
			"agy",
			"--model",
			named,
			...(explicitCwd ? ["--add-dir", explicitCwd] : []),
		];
		return { kind: "agy", command, model: named, env };
	}
	validateExternalHarnessTarget("claude", id, level);
	const command = [
		"claude",
		"--model",
		id,
		"--effort",
		level,
		"--settings",
		JSON.stringify({
			// Suggested text is indistinguishable from a draft in plain terminal captures.
			promptSuggestionEnabled: false,
		}),
	];
	return { kind: "claude", command, env };
}

const THINKING = new Set(["low", "medium", "high", "xhigh"]);
const AGY_MODEL_PATTERN =
	/^gemini-(4-(neon|hydrogen)|helium)-(low|medium|high|xhigh)$|^gemini-4-carbon-(low|medium|high)$/;
const AGY_EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;

export function resolveAgyModel(model: string, thinking: string): string {
	const suffix = model.match(AGY_EFFORT_SUFFIX)?.[1];
	if (suffix && suffix !== thinking) {
		throw new Error(
			`Conflicting Antigravity effort: ${model} specifies ${suffix}, not ${thinking}`,
		);
	}
	const named = suffix ? model : model + "-" + thinking;
	if (!AGY_MODEL_PATTERN.test(named)) {
		throw new Error("Unsupported Antigravity model or effort: " + named);
	}
	return named;
}

export function validateExternalHarnessTarget(
	harness: ExternalHarnessKind,
	model: string,
	thinking: string,
): void {
	if (harness === "agy") {
		resolveAgyModel(model, thinking);
		return;
	}
	if (!model.trim()) {
		throw new Error("Unsupported Claude model: empty model");
	}
	if (!THINKING.has(thinking) && thinking !== "max") {
		throw new Error("Unsupported Claude effort: " + thinking);
	}
}

export async function resolveHarness(
	profile: AgentProfile,
	cwd: string,
	stopPrefix: string,
	peerCliPath?: string,
): Promise<ResolvedHarness> {
	if (profile.harness === "pi") throw new Error("Expected an external profile");
	const { model: id, thinking: level } = profile;
	if (profile.harness === "agy") {
		const named = resolveAgyModel(id, level);
		const command = [
			await commandOnPath("agy", cwd),
			"--model",
			named,
			"--add-dir",
			cwd,
		];
		return { kind: "agy", command, model: named, stopPrefix };
	}
	validateExternalHarnessTarget("claude", id, level);
	const script = fileURLToPath(
		new URL("./antigravity/turn.mjs", import.meta.url),
	);
	const run = "exec node '" + script.replaceAll("'", "'\\''") + "' claude";
	const hooks = (command: string) => [
		{
			hooks: [
				{
					type: "command",
					command,
					timeout: 5,
				},
			],
		},
	];
	const notices = hooks(
		'if [ -n "$ZSH_VERSION" ]; then setopt localoptions nonomatch; fi; for f in "$SHEPHERDR_STOP_PREFIX".notice-*-*; do [ -f "$f" ] || continue; case "$f" in *.tmp) continue;; esac; ' +
			run +
			'; done; echo "{}"',
	);
	const command = [
		await commandOnPath("claude", cwd),
		...(peerCliPath
			? [
					"--mcp-config",
					JSON.stringify({
						mcpServers: {
							shepherdr: {
								command: process.execPath,
								args: [peerCliPath, "--mcp"],
								env: { SHEPHERDR_STOP_PREFIX: stopPrefix },
							},
						},
					}),
				]
			: []),
		"--model",
		id,
		"--effort",
		level,
		"--settings",
		JSON.stringify({
			// Suggested text is indistinguishable from a draft in plain terminal captures.
			promptSuggestionEnabled: false,
			hooks: {
				Stop: hooks(run),
				UserPromptSubmit: notices,
				PostToolBatch: notices,
			},
		}),
	];
	return { kind: "claude", command, stopPrefix };
}

async function commandOnPath(name: string, cwd: string): Promise<string> {
	for (const directory of (process.env["PATH"] || "").split(delimiter)) {
		const path = resolve(cwd, directory || ".", name);
		try {
			if (!(await stat(path)).isFile()) continue;
			await access(path, constants.X_OK);
			return path;
		} catch (error) {
			if (
				!error ||
				typeof error !== "object" ||
				!("code" in error) ||
				!["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code))
			)
				throw error;
		}
	}
	throw new Error(
		name +
			" is not on PATH. Install that subscription CLI before spawning this model.",
	);
}
