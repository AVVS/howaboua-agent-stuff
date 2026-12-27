// Server implementation of FeedKind (tool switches + bot chain guardrails).
import { arr, bool, int, obj, type Static } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	DEFAULT_GUARDRAILS,
	type FeedGuardrails,
	FeedKind,
	FEED_SWITCHES,
	FeedSwitch,
} from "../contract.ts";
import { feedPlugin, type RoamFacetHost } from "../plugin.ts";

const FeedToolsStateSchema = obj({
	disabled: arr(FeedSwitch),
	maxBotChainDepth: int({ min: 0, max: 50 }),
	botCooldownSeconds: int({ min: 0, max: 3600 }),
	pauseBotAuto: bool(),
});
type FeedToolsState = Static<typeof FeedToolsStateSchema>;

const FeedToolsValue = feedPlugin.thingValue(FeedKind, "feed-tools", {
	version: 1,
	schema: FeedToolsStateSchema,
	empty: {
		disabled: [],
		...DEFAULT_GUARDRAILS,
	},
});

function normalizeDisabled(list: readonly FeedSwitch[]): FeedSwitch[] {
	const set = new Set<string>(list);
	return FEED_SWITCHES.filter((sw) => set.has(sw));
}

export function createGuardrailHolder() {
	let current: FeedGuardrails = { ...DEFAULT_GUARDRAILS };
	return {
		get: (): FeedGuardrails => current,
		set: (next: FeedGuardrails) => {
			current = { ...next };
		},
	};
}

export type GuardrailHolder = ReturnType<typeof createGuardrailHolder>;

export function serveFeedKind(
	host: RoamFacetHost,
	guardrails: GuardrailHolder,
) {
	thingServer(host, FeedKind, {
		values: [FeedToolsValue],
		making: async ({ thing, input }, ctx) => {
			const next: FeedToolsState = {
				disabled: normalizeDisabled(input.disabled),
				maxBotChainDepth: input.maxBotChainDepth,
				botCooldownSeconds: input.botCooldownSeconds,
				pauseBotAuto: input.pauseBotAuto,
			};
			await FeedToolsValue.start(thing, next, ctx);
			guardrails.set({
				maxBotChainDepth: next.maxBotChainDepth,
				botCooldownSeconds: next.botCooldownSeconds,
				pauseBotAuto: next.pauseBotAuto,
			});
		},
		implement: ({ self, thing }) => {
			const state = FeedToolsValue.at(self, thing);
			return {
				disabled: () =>
					self.derive([state.value], ([v]) => normalizeDisabled(v.disabled)),
				maxBotChainDepth: () =>
					self.derive([state.value], ([v]) => {
						guardrails.set({
							maxBotChainDepth: v.maxBotChainDepth,
							botCooldownSeconds: v.botCooldownSeconds,
							pauseBotAuto: v.pauseBotAuto,
						});
						return v.maxBotChainDepth;
					}),
				botCooldownSeconds: () =>
					self.derive([state.value], ([v]) => v.botCooldownSeconds),
				pauseBotAuto: () => self.derive([state.value], ([v]) => v.pauseBotAuto),
				switchTool: async ({ tool, on }, ctx) => {
					let nextDisabled: FeedSwitch[] = [];
					await state.update((current) => {
						const set = new Set<FeedSwitch>(current.disabled);
						if (on) set.delete(tool);
						else set.add(tool);
						nextDisabled = normalizeDisabled([...set]);
						return { ...current, disabled: nextDisabled };
					}, ctx);
					return nextDisabled;
				},
				setGuardrails: async (input, ctx) => {
					await state.update(
						(current) => ({
							...current,
							maxBotChainDepth: input.maxBotChainDepth,
							botCooldownSeconds: input.botCooldownSeconds,
							pauseBotAuto: input.pauseBotAuto,
						}),
						ctx,
					);
					guardrails.set(input);
					return input;
				},
			};
		},
	});
}
