import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { searchResultPaths } from "../shared/subdir-agents/search-results.ts";
import {
	resolveWritten,
	shellDiscovery,
} from "../shared/subdir-agents/shell-commands.ts";

// Folders of the files a search found. Output can hold anything, so only a
// folder whose file exists on this machine is recorded, never a matched line.
export async function searchFolders(
	cmd: string,
	base: string,
	output: string,
	env: ExecutionEnv,
	context: Context,
) {
	const { searchBase } = shellDiscovery(cmd, base);
	if (!searchBase) return [];
	const folders = await Promise.all(
		searchResultPaths(output).map(async (path) => {
			const file = resolveWritten(searchBase, path)!;
			const info = await env.fileInfo(file, context);
			return info.ok && info.value.kind !== "directory"
				? file.slice(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")))
				: undefined;
		}),
	);
	return folders.filter((folder) => folder !== undefined);
}
