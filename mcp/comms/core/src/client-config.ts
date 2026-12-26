import { randomUUID } from "node:crypto";
import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
	compile,
	int,
	map,
	obj,
	opt,
	type Static,
	str,
} from "@earendil-works/pi-schema";

export const DEFAULT_COMMS_PORT = 47985;
export const BOARD_ID_PATTERN = /^[a-zA-Z0-9_.-]+$/;
export const AUTHOR_LABEL_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

function defaultCommsHome(): string {
	const home = process.env["AGENT_COMMS_HOME"];
	if (home && isAbsolute(home)) return home;
	return join(homedir(), ".agents", "howaboua-agent-comms");
}

export function agentCommsConfigPath(filename: string): string {
	return join(defaultCommsHome(), filename);
}

export function defaultBoardArchivePath(): string {
	return join(defaultCommsHome(), "board.sqlite");
}

export function defaultNotesArchivePath(): string {
	return join(defaultCommsHome(), "notes.sqlite");
}

function nonEmptyEnv(name: string): string | undefined {
	const raw = process.env[name]?.trim();
	return raw ? raw : undefined;
}

export function resolveCommsArchiveEnv(): string | undefined {
	const raw = nonEmptyEnv("AGENT_COMMS_ARCHIVE");
	return raw ? resolve(raw) : undefined;
}

export function writeAtomicJsonFile(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", {
			mode: 0o600,
			flag: "wx",
		});
		renameSync(temp, path);
	} finally {
		rmSync(temp, { force: true });
	}
}

export function readOptionalJsonFile(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return undefined;
		throw error;
	}
}

const ClientHubEntrySchema = obj(
	{
		token: opt(str({ minLength: 1 })),
		boardId: opt(str({ pattern: BOARD_ID_PATTERN.source })),
		author: opt(str({ pattern: AUTHOR_LABEL_PATTERN.source })),
	},
	{ open: false },
);
export type CommsClientHubEntry = Static<typeof ClientHubEntrySchema>;

const ClientConfigFileSchema = obj(
	{
		url: opt(str({ minLength: 1 })),
		token: opt(str({ minLength: 1 })),
		boardId: opt(str({ pattern: BOARD_ID_PATTERN.source })),
		author: opt(str({ pattern: AUTHOR_LABEL_PATTERN.source })),
		hubs: opt(map(ClientHubEntrySchema)),
	},
	{ open: false },
);
export type CommsClientFileConfig = Static<typeof ClientConfigFileSchema>;
const clientFileValidator = compile(ClientConfigFileSchema);

const ClientConfigSchema = obj(
	{
		url: str({ minLength: 1 }),
		token: opt(str({ minLength: 1 })),
		boardId: opt(str({ pattern: BOARD_ID_PATTERN.source })),
		author: opt(str({ pattern: AUTHOR_LABEL_PATTERN.source })),
	},
	{ open: false },
);
export type CommsClientConfig = Static<typeof ClientConfigSchema>;
const clientValidator = compile(ClientConfigSchema);

const ServerConfigSchema = obj(
	{
		archivePath: str({ minLength: 1 }),
		notesPath: opt(str({ minLength: 1 })),
		host: str({ minLength: 1 }),
		port: int({ minimum: 1, maximum: 65535 }),
		token: opt(str({ minLength: 1 })),
		defaultBoardId: opt(str({ pattern: BOARD_ID_PATTERN.source })),
	},
	{ open: false },
);
export type CommsServerConfig = Static<typeof ServerConfigSchema>;
const serverValidator = compile(ServerConfigSchema);

export function normalizeServerUrl(url: string): string {
	const parsed = new URL(url);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		throw new Error("Comms server URL must use http:// or https://");
	return parsed.toString().replace(/\/+$/, "");
}

export function isLoopbackHost(host: string): boolean {
	return (
		host === "127.0.0.1" ||
		host === "::1" ||
		host === "localhost" ||
		host === "[::1]"
	);
}

function normalizeClientFileConfig(raw: unknown): CommsClientFileConfig {
	const parsed = clientFileValidator.validate(raw);
	if (!parsed.ok)
		throw new Error("Expected { url?, token?, boardId?, author?, hubs? }");
	const { url, token, boardId, author, hubs } = parsed.value;
	if (url === undefined) {
		if (token !== undefined || boardId !== undefined)
			throw new Error("Top-level token or boardId requires a top-level url");
		if (!hubs || Object.keys(hubs).length === 0)
			throw new Error(
				"Client config must specify url or at least one entry in hubs",
			);
	}
	let normalizedHubs: Record<string, CommsClientHubEntry> | undefined;
	if (hubs !== undefined) {
		normalizedHubs = {};
		for (const [rawHubUrl, entry] of Object.entries(hubs)) {
			const normalizedHubUrl = normalizeServerUrl(rawHubUrl);
			if (Object.hasOwn(normalizedHubs, normalizedHubUrl))
				throw new Error(
					`Duplicate hub URL in client config: ${normalizedHubUrl}`,
				);
			normalizedHubs[normalizedHubUrl] = entry;
		}
	}
	return {
		...(url !== undefined ? { url: normalizeServerUrl(url) } : {}),
		...(token !== undefined ? { token } : {}),
		...(boardId !== undefined ? { boardId } : {}),
		...(author !== undefined ? { author } : {}),
		...(normalizedHubs && Object.keys(normalizedHubs).length > 0
			? { hubs: normalizedHubs }
			: {}),
	};
}

export function readCommsClientFileConfig(): CommsClientFileConfig | undefined {
	const file = agentCommsConfigPath("client.json");
	try {
		const raw = readOptionalJsonFile(file);
		if (raw === undefined) return undefined;
		return normalizeClientFileConfig(raw);
	} catch (error) {
		throw new Error(
			`Cannot read Comms client config at ${file}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

export function readCommsClientConfig(): CommsClientConfig | undefined {
	const saved = readCommsClientFileConfig();
	if (!saved?.url) return undefined;
	return {
		url: saved.url,
		...(saved.token !== undefined ? { token: saved.token } : {}),
		...(saved.boardId !== undefined ? { boardId: saved.boardId } : {}),
		...(saved.author !== undefined ? { author: saved.author } : {}),
	};
}

export function writeCommsClientFileConfig(
	value: CommsClientFileConfig,
): CommsClientFileConfig {
	const normalized = normalizeClientFileConfig(value);
	writeAtomicJsonFile(agentCommsConfigPath("client.json"), normalized);
	return normalized;
}

export function writeCommsClientConfig(
	value: CommsClientConfig,
): CommsClientConfig {
	const parsed = clientValidator.validate({
		...value,
		url: normalizeServerUrl(value.url),
	});
	if (!parsed.ok) throw new Error("Invalid Comms client configuration");
	writeAtomicJsonFile(agentCommsConfigPath("client.json"), parsed.value);
	return parsed.value;
}

export function readCommsServerConfig(): CommsServerConfig | undefined {
	const file = agentCommsConfigPath("server.json");
	try {
		const raw = readOptionalJsonFile(file);
		if (raw === undefined) return undefined;
		const parsed = serverValidator.validate(raw);
		if (!parsed.ok)
			throw new Error(
				"Expected { archivePath, notesPath?, host, port, token?, defaultBoardId? }",
			);
		return {
			...parsed.value,
			archivePath: resolve(parsed.value.archivePath),
			...(parsed.value.notesPath
				? { notesPath: resolve(parsed.value.notesPath) }
				: {}),
		};
	} catch (error) {
		throw new Error(
			`Cannot read Comms server config at ${file}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

export function writeCommsServerConfig(
	value: CommsServerConfig,
): CommsServerConfig {
	const normalized: CommsServerConfig = {
		...value,
		archivePath: resolve(value.archivePath),
		...(value.notesPath ? { notesPath: resolve(value.notesPath) } : {}),
	};
	const parsed = serverValidator.validate(normalized);
	if (!parsed.ok) throw new Error("Invalid Comms server configuration");
	if (!isLoopbackHost(parsed.value.host) && !parsed.value.token)
		throw new Error(
			"Non-loopback Comms server binding requires a bearer token",
		);
	writeAtomicJsonFile(agentCommsConfigPath("server.json"), parsed.value);
	return parsed.value;
}

export function resolveCommsClientConnection(overrides?: {
	url?: string;
	token?: string;
	boardId?: string;
	author?: string;
}): CommsClientConfig | undefined {
	const explicitUrl = overrides?.url ?? nonEmptyEnv("AGENT_COMMS_URL");
	// Explicit local-archive env overrides saved client.json unless a remote URL is explicitly set.
	if (!explicitUrl && nonEmptyEnv("AGENT_COMMS_ARCHIVE")) return undefined;
	const saved = readCommsClientFileConfig();
	const url = explicitUrl ?? saved?.url;
	if (!url) return undefined;
	const normalizedUrl = normalizeServerUrl(url);
	// Never pair saved credentials or board defaults with a different overridden Hub URL.
	const savedMatchesTopLevel = saved?.url === normalizedUrl;
	const matchedHub =
		saved?.hubs && Object.hasOwn(saved.hubs, normalizedUrl)
			? saved.hubs[normalizedUrl]
			: undefined;
	const envUrl = nonEmptyEnv("AGENT_COMMS_URL");
	let envUrlMatches = overrides?.url === undefined;
	if (!envUrlMatches) {
		if (envUrl !== undefined) {
			try {
				envUrlMatches = normalizeServerUrl(envUrl) === normalizedUrl;
			} catch {
				envUrlMatches = false;
			}
		} else {
			envUrlMatches = savedMatchesTopLevel;
		}
	}
	const savedToken = savedMatchesTopLevel
		? (saved?.token ?? matchedHub?.token)
		: matchedHub?.token;
	const token =
		overrides?.token ??
		(envUrlMatches ? nonEmptyEnv("AGENT_COMMS_TOKEN") : undefined) ??
		savedToken;
	const savedBoardId = savedMatchesTopLevel
		? (saved?.boardId ?? matchedHub?.boardId)
		: matchedHub?.boardId;
	const envBoardId = process.env["AGENT_COMMS_BOARD_ID"];
	// Explicit empty AGENT_COMMS_BOARD_ID="" selects the Hub default board without saved fallback.
	const boardId =
		overrides?.boardId ??
		(envUrlMatches && envBoardId !== undefined
			? envBoardId.trim() || undefined
			: savedBoardId);
	const savedAuthor =
		(savedMatchesTopLevel ? saved?.author : undefined) ??
		matchedHub?.author ??
		saved?.author;
	const author =
		overrides?.author ?? nonEmptyEnv("AGENT_COMMS_AUTHOR") ?? savedAuthor;
	if (boardId !== undefined && !BOARD_ID_PATTERN.test(boardId))
		throw new Error("Invalid Board ID");
	if (author !== undefined && !AUTHOR_LABEL_PATTERN.test(author))
		throw new Error(
			"Author label must be 1-64 letters, digits, underscores or hyphens",
		);
	return {
		url: normalizedUrl,
		...(token ? { token } : {}),
		...(boardId ? { boardId } : {}),
		...(author ? { author } : {}),
	};
}
