// Async wake dispatcher for bots/guests tagged or replied to in the feed.
// Enforces bot-chain guardrails while ensuring human mentions always wake.
import { reportError } from "@earendil-works/pi-roam/v1";
import type { RoamContext } from "../plugin.ts";
import type { FeedActorProvider, FeedWakeEvent } from "../registries.ts";
import type { guardrailsFor } from "./kind.ts";

type WakeTarget = {
	actorId: string;
	kind: "bot" | "guest";
	reason: FeedWakeEvent["reason"];
};
type WakePost = Omit<FeedWakeEvent, "reason">;

export class WakeDispatcher {
	private readonly providers: () => readonly FeedActorProvider[];
	private readonly guardrails: typeof guardrailsFor;
	private readonly inFlight = new Set<Promise<void>>();
	private readonly lastWake = new Map<string, number>();
	private closed = false;

	constructor(
		providers: () => readonly FeedActorProvider[],
		guardrails: typeof guardrailsFor,
	) {
		this.providers = providers;
		this.guardrails = guardrails;
	}

	enqueue(
		targets: readonly WakeTarget[],
		event: WakePost,
		ctx: RoamContext,
	): void {
		if (this.closed || targets.length === 0) return;
		const job = this.dispatch(targets, event, ctx)
			.catch((error: unknown) => {
				if (!this.closed && !ctx.abortSignal?.aborted)
					reportError("feed wake guardrails", error, ctx);
			})
			.finally(() => this.inFlight.delete(job));
		this.inFlight.add(job);
	}

	private async dispatch(
		targets: readonly WakeTarget[],
		event: WakePost,
		ctx: RoamContext,
	) {
		const human = event.authorKind === "person";
		const limits = human
			? undefined
			: await this.guardrails(event.workspace, ctx);
		if (this.closed || ctx.abortSignal?.aborted) return;
		if (!human && (!limits || limits.pauseBotAuto)) return;
		if (
			limits &&
			limits.maxBotChainDepth > 0 &&
			event.depth > limits.maxBotChainDepth
		)
			return;
		const now = Date.now();
		const cooldownMs = (limits?.botCooldownSeconds ?? 0) * 1_000;
		const providers = this.providers();
		if (providers.length === 0) return;

		const deliveries: Promise<void>[] = [];
		for (const target of targets) {
			if (target.actorId === event.authorId) continue;
			if (!human) {
				const key = `${event.workspace ?? ""}:${target.actorId}:${event.rootId}`;
				const prev = this.lastWake.get(key) ?? 0;
				if (cooldownMs > 0 && now - prev < cooldownMs) continue;
				this.lastWake.set(key, now);
			}
			const matching = providers.filter((p) => p.kind === target.kind);
			if (matching.length === 0) continue;
			const fullEvent: FeedWakeEvent = { ...event, reason: target.reason };
			const job = (async () => {
				for (const provider of matching) {
					const outcome = await provider.wake(target.actorId, fullEvent, ctx);
					if (outcome !== "skipped") return;
				}
			})().catch((error: unknown) => {
				if (!this.closed && !ctx.abortSignal?.aborted) {
					reportError(`feed wake ${target.actorId}`, error, ctx);
				}
			});
			deliveries.push(job);
		}
		if (this.lastWake.size > 2_000) {
			const cutoff = now - Math.max(cooldownMs, 3_600_000);
			for (const [k, ts] of this.lastWake) {
				if (ts < cutoff) this.lastWake.delete(k);
			}
		}
		await Promise.all(deliveries);
	}

	async close(): Promise<void> {
		this.closed = true;
		this.lastWake.clear();
		if (this.inFlight.size > 0) {
			await Promise.allSettled([...this.inFlight]);
		}
	}
}
