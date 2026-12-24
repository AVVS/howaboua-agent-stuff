import { createHash, randomBytes } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	rename,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { rexServerStatus } from "./cli.js";

export const REX_BLOCK_BINDING_PROTOCOL = 1;

export interface RexBlockBinding {
	protocol: typeof REX_BLOCK_BINDING_PROTOCOL;
	blockId: string;
	hostId: string;
	sessionFile: string;
	sessionId: string;
	worker: boolean;
	name?: string;
	pid: number;
}

export function rexBlockHash(blockId: string): string {
	return createHash("sha256").update(blockId).digest("hex").slice(0, 16);
}

export function rexBlockBindingDir(): string {
	return join(getAgentDir(), "shepherdr", "rex", "blocks");
}

export function rexBlockBindingPath(blockId: string): string {
	return join(rexBlockBindingDir(), `${rexBlockHash(blockId)}.json`);
}

function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function parseRexBlockBinding(
	value: unknown,
): RexBlockBinding | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value))
		return undefined;
	const record = value as Record<string, unknown>;
	if (
		record["protocol"] !== REX_BLOCK_BINDING_PROTOCOL ||
		typeof record["blockId"] !== "string" ||
		!record["blockId"] ||
		typeof record["hostId"] !== "string" ||
		!record["hostId"] ||
		typeof record["sessionFile"] !== "string" ||
		!record["sessionFile"] ||
		typeof record["sessionId"] !== "string" ||
		!record["sessionId"] ||
		typeof record["worker"] !== "boolean" ||
		typeof record["pid"] !== "number" ||
		!Number.isInteger(record["pid"]) ||
		record["pid"] <= 0
	)
		return undefined;
	if (record["name"] !== undefined && typeof record["name"] !== "string")
		return undefined;
	return {
		protocol: REX_BLOCK_BINDING_PROTOCOL,
		blockId: record["blockId"],
		hostId: record["hostId"],
		sessionFile: record["sessionFile"],
		sessionId: record["sessionId"],
		worker: record["worker"],
		...(typeof record["name"] === "string" ? { name: record["name"] } : {}),
		pid: record["pid"],
	};
}

export async function readRexBlockBinding(
	blockId: string,
	hostId: string,
): Promise<RexBlockBinding | undefined> {
	let raw: string;
	try {
		raw = await readFile(rexBlockBindingPath(blockId), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	const binding = parseRexBlockBinding(parsed);
	if (
		!binding ||
		binding.blockId !== blockId ||
		binding.hostId !== hostId ||
		!isPidAlive(binding.pid)
	)
		return undefined;
	return binding;
}

export async function readAllRexBlockBindings(
	hostId: string,
): Promise<Map<string, RexBlockBinding>> {
	const result = new Map<string, RexBlockBinding>();
	let entries: string[];
	try {
		entries = await readdir(rexBlockBindingDir());
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
		throw error;
	}
	const dir = rexBlockBindingDir();
	await Promise.all(
		entries.map(async (entry) => {
			if (!/^[a-f0-9]{16}\.json$/.test(entry)) return;
			try {
				const parsed: unknown = JSON.parse(
					await readFile(join(dir, entry), "utf8"),
				);
				const binding = parseRexBlockBinding(parsed);
				if (
					binding &&
					binding.hostId === hostId &&
					`${rexBlockHash(binding.blockId)}.json` === entry &&
					isPidAlive(binding.pid)
				)
					result.set(binding.blockId, binding);
			} catch {
				// Ignore unreadable or racing binding files.
			}
		}),
	);
	return result;
}

/** Publish after the peer inbox is live; never store the peer-inbox token. */
export async function publishRexBlockBinding(input: {
	blockId: string;
	sessionFile: string;
	sessionId: string;
	worker: boolean;
	name?: string;
	pid?: number;
}): Promise<() => Promise<void>> {
	const status = await rexServerStatus();
	const pid = input.pid ?? process.pid;
	const dir = rexBlockBindingDir();
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const path = rexBlockBindingPath(input.blockId);
	const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
	const binding: RexBlockBinding = {
		protocol: REX_BLOCK_BINDING_PROTOCOL,
		blockId: input.blockId,
		hostId: status.host_id,
		sessionFile: input.sessionFile,
		sessionId: input.sessionId,
		worker: input.worker,
		...(input.name ? { name: input.name } : {}),
		pid,
	};
	await writeFile(temporary, JSON.stringify(binding), {
		mode: 0o600,
		flag: "wx",
	});
	try {
		await rename(temporary, path);
	} catch (error) {
		await unlink(temporary).catch(() => undefined);
		throw error;
	}
	return async () => {
		try {
			const current = parseRexBlockBinding(
				JSON.parse(await readFile(path, "utf8")),
			);
			if (
				current &&
				current.sessionFile === input.sessionFile &&
				current.pid === pid
			)
				await unlink(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	};
}
