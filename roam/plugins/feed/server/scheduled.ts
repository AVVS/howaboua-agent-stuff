// Scheduled Feed posts: persisted queue + due-time publisher.
import {
	type EpochMs,
	epochNow,
	epochOf,
	eq,
	invalid,
	lte,
	query,
	reportError,
	type Static,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import type { ComposeInput, ScheduledPost } from "../contract.ts";
import type { RoamContext } from "../plugin.ts";
import { AccessChecker, type FeedCaller } from "./access.ts";
import { composePost } from "./mutations.ts";
import { ScheduledPostsTable } from "./tables.ts";
import { type ActorIdentity, optWs, safeJson, type StoreEnv } from "./types.ts";

const MIN_LEAD_MS = 15_000;
const MAX_LEAD_MS = 365 * 24 * 60 * 60_000;
const MAX_SCHEDULED_PER_AUTHOR = 20;

function toScheduledSummary(row: {
	readonly id: string;
	readonly scheduledFor: EpochMs;
	readonly createdAt: EpochMs;
	readonly inputJson: string;
}): ScheduledPost {
	const input = safeJson<Static<typeof ComposeInput>>(row.inputJson, {
		text: "",
	});
	return {
		id: row.id,
		scheduledFor: row.scheduledFor,
		createdAt: row.createdAt,
		text: input.text ?? "",
		workspace: input.workspace ?? null,
		mediaCount: input.media?.length ?? 0,
		hasPoll: Boolean(input.poll),
	};
}

export async function schedulePost(
	env: StoreEnv,
	caller: FeedCaller,
	author: ActorIdentity,
	args: {
		readonly input: Static<typeof ComposeInput>;
		readonly scheduledFor: EpochMs;
	},
	ctx: RoamContext,
): Promise<ScheduledPost> {
	const now = Date.now();
	if (args.scheduledFor < now + MIN_LEAD_MS) {
		throw invalid("args", "Pick a time in the future");
	}
	if (args.scheduledFor > now + MAX_LEAD_MS) {
		throw invalid("args", "Cannot schedule more than a year ahead");
	}
	const access = new AccessChecker(caller, env.runtime(), ctx);
	if (args.input.workspace) {
		if (!(await access.canReadWorkspace(optWs(args.input.workspace)))) {
			throw invalid("args", "You do not have access to this workspace");
		}
	}
	const text = args.input.text.trim();
	const hasMedia = (args.input.media?.length ?? 0) > 0;
	const hasCard = Boolean(args.input.card);
	const hasPoll = Boolean(args.input.poll);
	if (!text && !hasMedia && !hasCard && !hasPoll && !args.input.quoteOf) {
		throw invalid("args", "Post cannot be empty");
	}

	const id = uuidv7();
	const createdAt = epochNow();
	const normalizedInput: Static<typeof ComposeInput> = {
		...args.input,
		text,
	};
	const row = {
		id,
		authorId: author.id,
		authorKind: author.kind,
		authorJson: JSON.stringify(author),
		callerJson: JSON.stringify(caller),
		inputJson: JSON.stringify(normalizedInput),
		scheduledFor: args.scheduledFor,
		createdAt,
	};
	await env.tx(async (tx) => {
		const existing = await tx.page(
			env.tables.scheduled,
			query(ScheduledPostsTable)
				.where((r) => eq(r.authorId, author.id))
				.orderBy((r) => r.scheduledFor, "asc"),
			MAX_SCHEDULED_PER_AUTHOR,
		);
		if (existing.items.length >= MAX_SCHEDULED_PER_AUTHOR) {
			throw invalid(
				"args",
				`At most ${MAX_SCHEDULED_PER_AUTHOR} scheduled posts allowed at once`,
			);
		}
		tx.put(env.tables.scheduled, row);
	}, ctx);
	return toScheduledSummary(row);
}

export async function listScheduledPosts(
	env: StoreEnv,
	authorId: string,
	ctx: RoamContext,
): Promise<ScheduledPost[]> {
	const rows = await env.tx(
		async (tx) =>
			(
				await tx.page(
					env.tables.scheduled,
					query(ScheduledPostsTable)
						.where((r) => eq(r.authorId, authorId))
						.orderBy((r) => r.scheduledFor, "asc"),
					200,
				)
			).items,
		ctx,
	);
	return rows.map(toScheduledSummary);
}

export async function cancelScheduledPost(
	env: StoreEnv,
	authorId: string,
	id: string,
	ctx: RoamContext,
): Promise<null> {
	await env.tx(async (tx) => {
		const row = await tx.get(env.tables.scheduled, { id });
		if (!row) return;
		if (row.authorId !== authorId) {
			throw invalid("args", "You can only cancel your own scheduled posts");
		}
		tx.delete(env.tables.scheduled, { id });
	}, ctx);
	return null;
}

export async function flushDueScheduledPosts(
	env: StoreEnv,
	ctx: RoamContext,
): Promise<void> {
	const now = epochOf(Date.now());
	const due = await env.tx(
		async (tx) =>
			(
				await tx.page(
					env.tables.scheduled,
					query(ScheduledPostsTable)
						.where((r) => lte(r.scheduledFor, now))
						.orderBy((r) => r.scheduledFor, "asc"),
					50,
				)
			).items,
		ctx,
	);
	for (const row of due) {
		if (ctx.abortSignal?.aborted) break;
		const author = safeJson<ActorIdentity | null>(row.authorJson, null);
		const caller = safeJson<FeedCaller | null>(row.callerJson, null);
		const input = safeJson<Static<typeof ComposeInput> | null>(
			row.inputJson,
			null,
		);
		if (!author || !caller || !input) {
			await env.tx(async (tx) => {
				tx.delete(env.tables.scheduled, { id: row.id });
			}, ctx);
			continue;
		}
		try {
			await composePost(
				env,
				caller,
				author,
				{
					...input,
					requestId: `scheduled:${row.id}`,
				},
				{},
				ctx,
			);
			await env.tx(async (tx) => {
				tx.delete(env.tables.scheduled, { id: row.id });
			}, ctx);
		} catch (error) {
			reportError(`feed scheduled post ${row.id}`, error, ctx);
			// Drop malformed/unpublishable scheduled items after logging so they don't loop forever.
			await env.tx(async (tx) => {
				tx.delete(env.tables.scheduled, { id: row.id });
			}, ctx);
		}
	}
}
