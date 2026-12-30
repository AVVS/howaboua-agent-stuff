import { setImmediate } from "node:timers/promises";
import type { Context, PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { inventory } from "./access.ts";
import { readPage } from "./source.ts";
import { advance, empty, type Progress } from "./totals.ts";

export function list(runtime: ServerRuntime, person: PersonId, ctx: Context) {
	return runtime.host.root(inventory, ctx, {
		principal: { kind: "person", person, name: "" },
	});
}

function step(
	root: string,
	session: SessionId,
	state: Progress,
	person: PersonId,
): Progress {
	const page = readPage(root, session, state);
	if ("reset" in page) return empty();
	if ("unchanged" in page)
		return state.failed ? { ...state, failed: false } : state;
	if ("end" in page)
		return {
			...state,
			next: 0,
			seq: state.start < 0 ? page.seq : state.start,
			failed: false,
		};
	return advance(state, page.id, page.batch, page.seq, person);
}

export async function collect(
	runtime: ServerRuntime,
	person: PersonId,
	ctx: Context,
	load: (session: SessionId) => Promise<Progress | undefined>,
	save: (session: SessionId, value: Progress) => Promise<boolean>,
	removed: ReadonlySet<SessionId>,
) {
	const sessions = await list(runtime, person, ctx);
	// One page per session per round keeps a single long history from starving short chats.
	let pending = sessions.map((row) => row.session);
	for (let round = 0; pending.length && round < 1024; round++) {
		const next: SessionId[] = [];
		for (const session of pending) {
			ctx.abortSignal?.throwIfAborted();
			const previous = (await load(session)) ?? empty();
			ctx.abortSignal?.throwIfAborted();
			if (removed.has(session)) continue;
			let state: Progress;
			try {
				state = step(runtime.dataDir, session, previous, person);
			} catch {
				// A missing file, locked WAL, or unknown schema is a visible coverage gap. Never report source diagnostics.
				state = previous.failed ? previous : { ...previous, failed: true };
			}
			if (
				state !== previous &&
				(await save(session, state)) &&
				!state.failed &&
				(state.next !== 0 || state.seq < 0)
			)
				next.push(session);
			await setImmediate();
		}
		pending = next;
	}
}
