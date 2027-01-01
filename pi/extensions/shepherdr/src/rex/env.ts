export function isRexSelected(env: NodeJS.ProcessEnv = process.env): boolean {
	return Boolean(env["REX_BLOCK"]) && !env["HC_TERMINAL_SOCKET"];
}

export function rexBlockId(
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	return isRexSelected(env) ? env["REX_BLOCK"] : undefined;
}
