import {
	contribute,
	defineFacet,
	untilAborted,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	HarnessPlugins,
	type HeldThing,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type Budget,
	mentionExpander,
} from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	FEED_SWITCHES,
	type FeedId,
	FeedKind,
	FeedPostMention,
	FeedWorkerApi,
} from "./contract.ts";
import { formatPost } from "./format-post.ts";
import { feedPlugin } from "./plugin.ts";
import {
	FeedCardValidator,
	type FeedCardValidatorService,
} from "./registries.ts";
import { buildFeedConfigTools } from "./worker/config-tools.ts";
import { DESCRIPTION, STANDING } from "./worker/tool-copy.ts";
import { buildFeedTool, FEED_TOOL } from "./worker/tools.ts";

const usable = (held: HeldThing<typeof FeedKind>) =>
	withTicks(held.ref, "read");

const ENCODER = new TextEncoder();

function trimToBudget(text: string, budget: Budget, postId: string) {
	const lines = text.split("\n");
	const kept: string[] = [];
	let bytes = 0;
	for (const line of lines) {
		const nextBytes =
			bytes + ENCODER.encode(line).length + (kept.length ? 1 : 0);
		if (
			(kept.length > 0 && nextBytes > budget.bytes) ||
			kept.length >= budget.lines
		) {
			break;
		}
		bytes = nextBytes;
		kept.push(line);
	}
	if (kept.length === 0 && lines[0]) {
		kept.push(lines[0].slice(0, Math.max(1, budget.bytes)));
	}
	const cut =
		kept.length < lines.length
			? `${lines.length - kept.length} more lines; ${FEED_TOOL}({ action: "thread", post_id: "${postId}" }) gives the full thread`
			: undefined;
	return { text: kept.join("\n"), cut };
}

export default defineFacet((host, self) => {
	let cardValidator: FeedCardValidatorService | undefined;

	host.serve(FeedCardValidator, {
		compose(table) {
			return table.find(({ value }) => value)?.value;
		},
	});

	contribute(host, feedPlugin.id("card-validator"), (part) => {
		const validator = part.registry(FeedCardValidator);
		part.on(validator, ({ value }) => {
			cardValidator = value;
		});
		part.onLive(async (ctx) => {
			cardValidator = validator.value;
			try {
				await untilAborted(ctx);
			} finally {
				cardValidator = undefined;
			}
		});
	});

	mentionExpander(self, FeedPostMention, {
		ids: ({ postId }) => [["post_id", postId]],
		available: async ({ postId }, _at, ctx) => {
			const ok = await (
				await ctx.get(FeedWorkerApi, {})
			)
				.checkPost({ postId }, ctx)
				.catch(() => false);
			return ok ? { kind: "readable" } : { kind: "unavailable" };
		},
		expand: async ({ postId }, _at, budget, ctx) => {
			try {
				const api = await ctx.get(FeedWorkerApi, {});
				const res = await api.thread({ postId }, ctx);
				const summary: string[] = [formatPost(res.post)];
				if (res.parents.length || res.replies.length) {
					summary.push(
						`Thread context: ${res.parents.length} parent${res.parents.length === 1 ? "" : "s"}, ${res.replies.length} repl${res.replies.length === 1 ? "y" : "ies"}.`,
					);
				}
				const { text, cut } = trimToBudget(summary.join("\n"), budget, postId);
				return {
					kind: "expanded",
					attributes: [
						["author", `@${res.post.author.handle}`],
						...(res.post.workspaceName
							? [["workspace", res.post.workspaceName] as const]
							: []),
					],
					content: [{ type: "text", text }],
					...(cut ? { cut } : {}),
				};
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "Feed post unavailable";
				if (/not found|do not have access/iu.test(message)) {
					return { kind: "unavailable", reason: message };
				}
				return { kind: "failed", reason: message };
			}
		},
	});

	self.contribute(HarnessPlugins, [
		defineExtension({
			name: feedPlugin.id("guide"),
			sections: [
				section("feed", ({ agent }) =>
					agent.callable.some(({ name }) => name === FEED_TOOL)
						? STANDING
						: undefined,
				),
			],
		}),
	]);

	thingHarness(self, FeedKind, (things, { here }) => {
		const own = things.at(-1);
		const use = own && usable(own);
		if (!own || !use) return {};
		const disabled = new Set<string>(use.disabled.value);
		const anyEnabled = FEED_SWITCHES.some((sw) => !disabled.has(sw));
		return {
			description: DESCRIPTION,
			tools: [
				...(anyEnabled
					? [
							buildFeedTool(
								disabled,
								() => cardValidator,
								() => here.info.value.parent,
							),
						]
					: []),
				...buildFeedConfigTools(here, own.thing as FeedId),
			],
			again: againWhen([use.disabled], JSON.stringify),
		};
	});
});
