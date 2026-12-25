import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentProfile } from "./profiles.js";

export type HarnessKind = AgentProfile["harness"];
export type ExternalHarnessKind = Exclude<HarnessKind, "pi">;

export type ResolvedHarness = { stopPrefix: string } & (
	| { kind: "agy"; command: string[]; model: string }
	| { kind: "claude"; command: string[] }
);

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
