// Async wake dispatcher for bots/guests tagged or replied to in the feed.
// Enforces bot-chain guardrails while ensuring human mentions always wake.
import { reportError } from "@earendil-works/pi-roam/v1";
import type { RoamContext } from "../plugin.ts";
import type { FeedActorProvider, FeedWakeEvent } from "../registries.ts";
import type { GuardrailHolder } from "./kind.ts";

export class WakeDispatcher {
	private readonly providers: () => readonly FeedActorProvider[];
	private readonly guardrails: GuardrailHolder;
	private readonly inFlight = new Set<Promise<void>>();
	private readonly lastWake = new Map<string, number>();
	private closed = false;

	constructor(
		providers: () => readonly FeedActorProvider[],
		guardrails: GuardrailHolder,
	) {
		this.providers = providers;
		this.guardrails = guardrails;
	}

	enqueue(
		targets: readonly {
			actorId: string;
			kind: "bot" | "guest";
			reason: "mention" | "reply" | "quote";
		}[],
		event: Omit<FeedWakeEvent, "reason">,
		ctx: RoamContext,
	): void {
		if (this.closed || targets.length === 0) return;
		const isHuman = event.authorKind === "person";
		const { maxBotChainDepth, botCooldownSeconds, pauseBotAuto } =
			this.guardrails.get();
		const now = Date.now();
		const cooldownMs = botCooldownSeconds * 1_000;
		const providers = this.providers();
		if (providers.length === 0) return;

		for (const target of targets) {
			if (target.actorId === event.authorId) continue;
			if (!isHuman) {
				if (pauseBotAuto) continue;
				if (maxBotChainDepth > 0 && event.depth > maxBotChainDepth) continue;
				const key = `${target.actorId}:${event.rootId}`;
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
			})()
				.catch((error: unknown) => {
					if (!this.closed && !ctx.abortSignal?.aborted) {
						reportError(`feed wake ${target.actorId}`, error, ctx);
					}
				})
				.finally(() => {
					this.inFlight.delete(job);
				});
			this.inFlight.add(job);
		}
		if (this.lastWake.size > 2_000) {
			const cutoff = now - Math.max(cooldownMs, 3_600_000);
			for (const [k, ts] of this.lastWake) {
				if (ts < cutoff) this.lastWake.delete(k);
			}
		}
	}

	async close(): Promise<void> {
		this.closed = true;
		this.lastWake.clear();
		if (this.inFlight.size > 0) {
			await Promise.allSettled([...this.inFlight]);
		}
	}
}
