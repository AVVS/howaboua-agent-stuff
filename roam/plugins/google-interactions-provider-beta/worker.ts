import {
	agentTool,
	bool,
	contribute,
	defineFacet,
	obj,
	opt,
} from "@earendil-works/pi-roam/v1";
import { chord, loadProvider } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { GoogleKind, GoogleStatus, GoogleStatusResult } from "./contract.ts";
import { installViewMedia } from "./media.ts";
import { googlePlugin } from "./plugin.ts";
import { generateContentApi, interactionsApi } from "./shared/model.ts";
import { googleTransport } from "./shared/transport.js";

export default defineFacet((host, self) => {
	const resolveMedia = installViewMedia(host, self);
	contribute(host, googlePlugin.id("worker"), (object) => {
		const lifetime = object.open(
			async () => new AbortController(),
			async (controller) => controller.abort(),
		);
		object.contribute(ModelProviderCode, [
			{
				kind: GoogleKind.name,
				async load() {
					const native = await loadProvider("google");
					if (!native) throw new Error("Missing pi-ai Google provider");
					return {
						...native,
						chatApis: [generateContentApi, interactionsApi],
						...googleTransport(native, lifetime.value.signal, resolveMedia),
					};
				},
			},
		]);
		thingHarness(object, GoogleKind, (things) => {
			if (things.length === 0) return {};
			const statusTool = defineTool({
				name: agentTool(GoogleKind.name, "status"),
				description:
					"Inspect accessible Howaboua Google providers, readiness, prompt-cache settings, and optional Google AI Ultra quota.",
				parameters: obj({
					includeUsage: opt(bool()),
				}),
				structuredOutputSchema: GoogleStatusResult,
				replay: "safe",
				async execute(args, _api, context) {
					const result = await chord(
						async (ctx) =>
							(await ctx.get(GoogleStatus, {})).inspect(
								args.includeUsage !== undefined
									? { includeUsage: args.includeUsage }
									: {},
								ctx,
							),
						context,
					);
					return answered(result);
				},
			});
			return {
				description: "Howaboua Google provider readiness and Ultra quota",
				tools: [statusTool],
			};
		});
	});
});
