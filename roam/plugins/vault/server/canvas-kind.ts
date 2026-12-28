// Server implementation of VaultCanvasKind: spatial canvases stored as native Roam Things.
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	type CanvasState,
	CanvasState as CanvasStateSchema,
	VaultCanvasKind,
} from "../contract.ts";
import { type RoamFacetHost, vaultPlugin } from "../plugin.ts";

export const DEFAULT_CANVAS_VIEWPORT = { x: 0, y: 0, zoom: 1 } as const;

const EMPTY_CANVAS_STATE: CanvasState = {
	nodes: [],
	edges: [],
	viewport: DEFAULT_CANVAS_VIEWPORT,
};

const VaultCanvasValue = vaultPlugin.thingValue(
	VaultCanvasKind,
	"vault-canvas",
	{
		version: 1,
		schema: CanvasStateSchema,
		empty: EMPTY_CANVAS_STATE,
	},
);

export function serveVaultCanvasKind(host: RoamFacetHost) {
	thingServer(host, VaultCanvasKind, {
		values: [VaultCanvasValue],
		making: async ({ thing, input }, ctx) => {
			await VaultCanvasValue.start(
				thing,
				{
					nodes: input.nodes ?? [],
					edges: input.edges ?? [],
					viewport: input.viewport ?? DEFAULT_CANVAS_VIEWPORT,
				},
				ctx,
			);
		},
		implement: ({ self, thing }) => {
			const state = VaultCanvasValue.at(self, thing);
			return {
				nodes: () => self.derive([state.value], ([v]) => v.nodes),
				edges: () => self.derive([state.value], ([v]) => v.edges),
				viewport: () => self.derive([state.value], ([v]) => v.viewport),
				save: async (next, ctx) => {
					const saved: CanvasState = {
						nodes: next.nodes,
						edges: next.edges,
						viewport: next.viewport,
					};
					await state.update(() => saved, ctx);
					return saved;
				},
			};
		},
	});
}
