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
import { FEED_SWITCHES, FeedKind } from "./contract.ts";
import { feedPlugin } from "./plugin.ts";
import {
	FeedCardValidator,
	type FeedCardValidatorService,
} from "./registries.ts";
import { DESCRIPTION, STANDING } from "./worker/tool-copy.ts";
import { buildFeedTool, FEED_TOOL } from "./worker/tools.ts";

const usable = (held: HeldThing<typeof FeedKind>) =>
	withTicks(held.ref, "read");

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
		if (!use) return {};
		const disabled = new Set<string>(use.disabled.value);
		const anyEnabled = FEED_SWITCHES.some((sw) => !disabled.has(sw));
		return {
			description: DESCRIPTION,
			tools: anyEnabled
				? [
						buildFeedTool(
							disabled,
							() => cardValidator,
							() => here.info.value.parent,
						),
					]
				: [],
			again: againWhen([use.disabled], JSON.stringify),
		};
	});
});
