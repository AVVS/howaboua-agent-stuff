import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	HarnessPlugins,
	type HeldThing,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { FeedKind } from "./contract.ts";
import { feedPlugin } from "./plugin.ts";
import {
	FeedCardValidator,
	type FeedCardValidatorService,
} from "./registries.ts";
import { feedPresentations, PccToolPresentation } from "./worker/pcc.ts";
import { DESCRIPTION, STANDING } from "./worker/tool-copy.ts";
import { buildFeedTools, FEED_READ_TOOL } from "./worker/tools.ts";

const usable = (held: HeldThing<typeof FeedKind>) =>
	withTicks(held.ref, "read");

export default defineFacet((host, self) => {
	let cardValidator: FeedCardValidatorService | undefined;

	host.serve(FeedCardValidator, {
		compose(table) {
			cardValidator = table.find(({ value }) => value)?.value;
			return cardValidator;
		},
	});

	contribute(host, feedPlugin.id("pcc-tools"), (part) => {
		part.contribute(PccToolPresentation, feedPresentations);
	});

	self.contribute(HarnessPlugins, [
		defineExtension({
			name: feedPlugin.id("guide"),
			sections: [
				section("feed", ({ agent }) =>
					agent.callable.some(({ name }) => name === FEED_READ_TOOL)
						? STANDING
						: undefined,
				),
			],
		}),
	]);

	const allTools = buildFeedTools(() => cardValidator);

	thingHarness(self, FeedKind, (things) => {
		const own = things.at(-1);
		const use = own && usable(own);
		if (!use) return {};
		const disabled = new Set<string>(use.disabled.value);
		const tools = allTools
			.filter((entry) => !disabled.has(entry.switch))
			.map((entry) => entry.tool);
		return {
			description: DESCRIPTION,
			tools,
			again: againWhen([use.disabled], JSON.stringify),
		};
	});
});
