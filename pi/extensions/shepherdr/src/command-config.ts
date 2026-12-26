import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { validateHubUrl } from "./harness.js";

export interface RemoteHostIdentity {
	id: string;
	label?: string;
	aliases?: readonly string[];
	catalogIds?: readonly string[];
}

export function commandConfigPath(): string {
	return resolve(getAgentDir(), "pi-shepherdr.json");
}

function object(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfigDocument():
	| { path: string; document: Record<string, unknown> }
	| undefined {
	const path = commandConfigPath();
	let source: string;
	try {
		source = readFileSync(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return undefined;
		throw new Error(`Could not read ${path}: ${String(error)}`, {
			cause: error,
		});
	}
	try {
		const document: unknown = JSON.parse(source);
		if (!object(document)) throw new Error("configuration must be an object");
		return { path, document };
	} catch (error) {
		throw new Error(`Could not read ${path}: ${String(error)}`, {
			cause: error,
		});
	}
}

export function readExtensionCommands(): Record<string, string> {
	const loaded = readConfigDocument();
	if (!loaded) return {};
	const { path, document } = loaded;
	try {
		const commands = document["extensionCommands"];
		if (commands === undefined) return {};
		if (!object(commands))
			throw new Error("extensionCommands must be an object");
		const entries = Object.entries(commands);
		const validated: [string, string][] = [];
		for (const [name, description] of entries) {
			if (!/^[^\s/]+$/.test(name))
				throw new Error(
					"extension command names must be nonempty, without slashes or whitespace",
				);
			if (typeof description !== "string" || !description.trim())
				throw new Error(
					`extensionCommands.${name} must be a nonempty description`,
				);
			validated.push([name, description]);
		}
		return Object.fromEntries(validated);
	} catch (error) {
		throw new Error(`Could not read ${path}: ${String(error)}`, {
			cause: error,
		});
	}
}

export function readRemoteHubUrls(): Record<string, string> {
	const loaded = readConfigDocument();
	if (!loaded) return {};
	const { path, document } = loaded;
	try {
		const urls = document["remoteHubUrls"];
		if (urls === undefined) return {};
		if (!object(urls)) throw new Error("remoteHubUrls must be an object");
		const validated: [string, string][] = [];
		for (const [hostKey, rawUrl] of Object.entries(urls)) {
			if (!hostKey || hostKey.trim() !== hostKey)
				throw new Error(
					"remoteHubUrls keys must be nonempty host IDs or labels without leading or trailing whitespace",
				);
			if (typeof rawUrl !== "string" || !rawUrl.trim())
				throw new Error(`remoteHubUrls.${hostKey} must be a nonempty URL`);
			validated.push([hostKey, validateHubUrl(rawUrl, true)]);
		}
		return Object.fromEntries(validated);
	} catch (error) {
		throw new Error(`Could not read ${path}: ${String(error)}`, {
			cause: error,
		});
	}
}

export function resolveRemoteHubUrlForHost(
	host: RemoteHostIdentity,
): string | undefined {
	const urls = readRemoteHubUrls();
	if (Object.hasOwn(urls, host.id)) return urls[host.id];
	if (host.label && Object.hasOwn(urls, host.label)) return urls[host.label];
	const secondaryKeys = [
		...new Set([...(host.aliases ?? []), ...(host.catalogIds ?? [])]),
	];
	const matches: Array<[string, string]> = [];
	for (const key of secondaryKeys) {
		if (Object.hasOwn(urls, key)) matches.push([key, urls[key]!]);
	}
	if (matches.length === 0) return undefined;
	const distinct = new Set(matches.map(([, url]) => url));
	if (distinct.size > 1) {
		throw new Error(
			`Conflicting remoteHubUrls entries in ${commandConfigPath()} for host ${JSON.stringify(host.label ?? host.id)}: ${matches.map(([key]) => key).join(", ")}`,
		);
	}
	return matches[0]![1];
}
