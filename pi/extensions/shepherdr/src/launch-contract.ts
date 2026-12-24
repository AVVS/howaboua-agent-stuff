import { closeTerminal } from "./core/agents.js";
import { type BackendConnection, isRexConnection } from "./rex/backend.js";
import type { PaneInfo } from "./types.js";

export const START_PLACEMENTS = [
	"new_workspace",
	"new_tab",
	"terminal",
] as const;

export interface StartAgentParams {
	cwd?: string;
	label?: string;
	name?: string;
	placement?: (typeof START_PLACEMENTS)[number];
	workspace?: string;
	outliveParent?: true;
}

export interface CreatedLocationCleanup {
	id: string;
	sessionId?: string;
	createdSession?: boolean;
}

export interface StartedAgent {
	agent: PaneInfo;
	cleanup?: CreatedLocationCleanup;
	id: string;
}

export class RolledBackAgentLaunchError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
	}
}

export class UnstartedAgentLaunchError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
	}
}

export function requiredStartField(
	value: string | undefined,
	field: string,
): string {
	if (!value?.trim()) throw new Error(`${field} is required for start`);
	return value.trim();
}

export async function rollbackCreatedLocation(
	client: BackendConnection,
	cleanup: CreatedLocationCleanup | undefined,
	cause: unknown,
): Promise<never> {
	if (!cleanup) throw cause;
	try {
		if (cleanup.createdSession && cleanup.sessionId && isRexConnection(client))
			await client.destroySession(cleanup.sessionId, cleanup.id);
		else await closeTerminal(client, cleanup.id);
	} catch (cleanupError) {
		throw new Error(
			`${cause instanceof Error ? cause.message : String(cause)}; rollback also failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
			{ cause },
		);
	}
	throw new RolledBackAgentLaunchError(cause);
}
