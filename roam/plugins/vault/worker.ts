import {
	defineFacet,
	type WorkspaceId,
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
	VAULT_SWITCHES,
	VaultKind,
	VaultNoteMention,
	VaultWorkerApi,
} from "./contract.ts";
import { vaultPlugin } from "./plugin.ts";
import { buildVaultConfigTools } from "./worker/config-tools.ts";
import { DESCRIPTION, STANDING } from "./worker/tool-copy.ts";
import { buildVaultTool, VAULT_TOOL } from "./worker/tools.ts";

const usable = (held: HeldThing<typeof VaultKind>) =>
	withTicks(held.ref, "read");

const ENCODER = new TextEncoder();

function trimToBudget(text: string, budget: Budget, noteId: string) {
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
			? `${lines.length - kept.length} more lines; ${VAULT_TOOL}({ action: "read", id: "${noteId}" }) gives the full note`
			: undefined;
	return { text: kept.join("\n"), cut };
}

export default defineFacet((_host, self) => {
	mentionExpander(self, VaultNoteMention, {
		ids: ({ noteId }) => [["note_id", noteId]],
		available: async ({ noteId }, _at, ctx) => {
			const ok = await (
				await ctx.get(VaultWorkerApi, {})
			)
				.checkNote({ id: noteId }, ctx)
				.catch(() => false);
			return ok ? { kind: "readable" } : { kind: "unavailable" };
		},
		expand: async ({ noteId }, _at, budget, ctx) => {
			try {
				const api = await ctx.get(VaultWorkerApi, {});
				const note = await api.getNote({ id: noteId }, ctx);
				const header = [
					`# ${note.title}`,
					`Path: ${note.path} (${note.spaceName})`,
					...(note.tags.length
						? [`Tags: ${note.tags.map((t) => `#${t}`).join(" ")}`]
						: []),
					...(note.backlinks.length
						? [
								`Backlinks: ${note.backlinks.map((b) => `[[${b.sourceTitle}]]`).join(", ")}`,
							]
						: []),
					"",
					note.content,
				].join("\n");
				const { text, cut } = trimToBudget(header, budget, noteId);
				return {
					kind: "expanded",
					attributes: [
						["path", note.path],
						["space", note.spaceName],
						...(note.noteType ? ([["type", note.noteType]] as const) : []),
					],
					content: [{ type: "text", text }],
					...(cut ? { cut } : {}),
				};
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "Vault note unavailable";
				if (/not found|do not have access/iu.test(message)) {
					return { kind: "unavailable", reason: message };
				}
				return { kind: "failed", reason: message };
			}
		},
	});

	self.contribute(HarnessPlugins, [
		defineExtension({
			name: vaultPlugin.id("guide"),
			sections: [
				section("vault", ({ agent }) =>
					agent.callable.some(({ name }) => name === VAULT_TOOL)
						? STANDING
						: undefined,
				),
			],
		}),
	]);

	thingHarness(self, VaultKind, (things, { here }) => {
		const own = things.at(-1);
		const use = own && usable(own);
		if (!own || !use) return {};
		const disabled = new Set<string>(use.disabled.value);
		const defaultScope = use.defaultScope.value;
		const dailyFolder = use.dailyFolder.value;
		const anyEnabled = VAULT_SWITCHES.some((sw) => !disabled.has(sw));
		return {
			description: DESCRIPTION,
			tools: [
				...(anyEnabled
					? [
							buildVaultTool(
								disabled,
								defaultScope,
								dailyFolder,
								() =>
									here.info.value.parent ??
									("session" as unknown as WorkspaceId),
							),
						]
					: []),
				...buildVaultConfigTools(here, own.thing),
			],
			again: againWhen(
				[use.disabled, use.defaultScope, use.dailyFolder],
				JSON.stringify,
			),
		};
	});
});
