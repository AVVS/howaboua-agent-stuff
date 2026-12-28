// Server implementation of VaultKind (tool switches + default write scope + daily folder).
import { arr, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	DEFAULT_VAULT_SETTINGS,
	DefaultWriteScope,
	VAULT_SWITCHES,
	VaultKind,
	VaultSwitch,
} from "../contract.ts";
import { type RoamFacetHost, vaultPlugin } from "../plugin.ts";

const VaultToolsStateSchema = obj({
	disabled: arr(VaultSwitch),
	defaultScope: DefaultWriteScope,
	dailyFolder: str({ min: 1, max: 120 }),
});
type VaultToolsState = Static<typeof VaultToolsStateSchema>;

const VaultToolsValue = vaultPlugin.thingValue(VaultKind, "vault-tools", {
	version: 1,
	schema: VaultToolsStateSchema,
	empty: DEFAULT_VAULT_SETTINGS,
});

function normalizeDisabled(list: readonly VaultSwitch[]): VaultSwitch[] {
	const set = new Set<string>(list);
	return VAULT_SWITCHES.filter((sw) => set.has(sw));
}

function normalizeDailyFolder(raw: string): string {
	const clean = raw
		.trim()
		.replaceAll("\\", "/")
		.replace(/^\/+|\/+$/g, "");
	return clean || "daily";
}

export function serveVaultKind(host: RoamFacetHost) {
	thingServer(host, VaultKind, {
		values: [VaultToolsValue],
		making: async ({ thing, input }, ctx) => {
			const next: VaultToolsState = {
				disabled: normalizeDisabled(input.disabled),
				defaultScope: input.defaultScope,
				dailyFolder: normalizeDailyFolder(input.dailyFolder),
			};
			await VaultToolsValue.start(thing, next, ctx);
		},
		implement: ({ self, thing }) => {
			const state = VaultToolsValue.at(self, thing);
			return {
				disabled: () =>
					self.derive([state.value], ([v]) => normalizeDisabled(v.disabled)),
				defaultScope: () => self.derive([state.value], ([v]) => v.defaultScope),
				dailyFolder: () => self.derive([state.value], ([v]) => v.dailyFolder),
				switchTool: async ({ tool, on }, ctx) => {
					let nextDisabled: VaultSwitch[] = [];
					await state.update((current) => {
						const set = new Set<VaultSwitch>(current.disabled);
						if (on) set.delete(tool);
						else set.add(tool);
						nextDisabled = normalizeDisabled([...set]);
						return { ...current, disabled: nextDisabled };
					}, ctx);
					return nextDisabled;
				},
				updateSettings: async (input, ctx) => {
					let updated = {
						defaultScope: DEFAULT_VAULT_SETTINGS.defaultScope,
						dailyFolder: DEFAULT_VAULT_SETTINGS.dailyFolder,
					};
					await state.update((current) => {
						const defaultScope = input.defaultScope ?? current.defaultScope;
						const dailyFolder = input.dailyFolder
							? normalizeDailyFolder(input.dailyFolder)
							: current.dailyFolder;
						updated = { defaultScope, dailyFolder };
						return { ...current, defaultScope, dailyFolder };
					}, ctx);
					return updated;
				},
			};
		},
	});
}
