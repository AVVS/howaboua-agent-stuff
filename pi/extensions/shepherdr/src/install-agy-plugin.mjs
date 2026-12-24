import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const stage = await mkdtemp(join(tmpdir(), "shepherdr-plugin-"));
try {
	await cp(new URL("./antigravity/", import.meta.url), stage, {
		recursive: true,
	});
	const cli = fileURLToPath(
		new URL("./external-peer-cli.mjs", import.meta.url),
	);
	const config = {
		mcpServers: {
			peer: { command: "node", args: [cli, "--agy-mcp"] },
		},
	};
	await writeFile(
		join(stage, "mcp_config.json"),
		JSON.stringify(config, null, 2),
	);
	execFileSync("agy", ["plugin", "validate", stage, "--strict"], {
		stdio: "inherit",
	});
	execFileSync("agy", ["plugin", "install", stage], { stdio: "inherit" });
} finally {
	await rm(stage, { recursive: true, force: true });
}
