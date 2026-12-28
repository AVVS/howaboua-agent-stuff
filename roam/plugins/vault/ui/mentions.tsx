import { Mention } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
	NeurologyIcon,
	useAction,
	useHeld,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ChipProps,
	type MentionTypePage,
	mentionType,
	type SourceProps,
} from "@earendil-works/pi-roam/v1/web/mentions";
import { useEffect } from "react";
import { VaultApi, VaultNoteMention } from "../contract.ts";
import { messages } from "../messages.ts";
import { VaultApp } from "../plugin.ts";
import { VAULT_READ } from "./context.tsx";
import { vaultRoute } from "./route.ts";

type Subject = { noteId: string };

const DEBOUNCE_MS = 140;

function VaultNoteSource({ query, base, report }: SourceProps<Subject>) {
	const hold = useHeld(VaultApi, {}, VAULT_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);

	useEffect(() => {
		if (!base) {
			report({ query, done: true, items: [] });
			return;
		}
		if (hold.kind === "loading") {
			report({ query, done: false, items: [] });
			return;
		}
		if (!held) {
			report({ query, done: true, items: [] });
			return;
		}
		let cancelled = false;
		const trimmed = query.trim();
		const timer = setTimeout(
			() => {
				void overlap(async (ctx) => {
					try {
						const { hits } = await held.plain.search(
							{ query: trimmed, limit: 10 },
							ctx,
						);
						if (cancelled) return;
						report({
							query,
							done: true,
							items: hits.map((hit, index) => ({
								key: hit.note.id,
								subject: { noteId: hit.note.id },
								label: hit.note.title,
								hint: `${hit.note.spaceName} · ${hit.note.path}`,
								score: trimmed
									? Math.max(
											1,
											rankLabel(
												trimmed,
												`${hit.note.title} ${hit.note.path} ${hit.note.aliases.join(" ")}`,
											),
										)
									: Math.max(0.1, 1 - index * 0.05),
							})),
						});
					} catch {
						if (!cancelled) report({ query, done: true, items: [] });
					}
				});
			},
			trimmed ? DEBOUNCE_MS : 0,
		);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [base, held, hold.kind, overlap, query, report]);

	return null;
}

const VaultNoteChip = ({ label, WithTooltip }: ChipProps<Subject>) => (
	<WithTooltip
		render={
			<Mention
				data-chip-kind="mention"
				data-mention-type={VaultNoteMention.name}
			/>
		}
		tooltip={label}
	>
		{`[[${label}]]`}
	</WithTooltip>
);

export function mentionVaultNotes(self: FacetSelf) {
	const page: MentionTypePage<Subject> = {
		title: messages.message("mentionVaultNotes"),
		icon: NeurologyIcon,
		source: VaultNoteSource,
		chip: VaultNoteChip,
		open: ({ noteId }, _label, where) => ({
			kind: "target",
			target: { kind: "workspace", workspace: where.workspace },
			to: {
				kind: "app",
				app: VaultApp,
				piece: vaultRoute.format({ kind: "note", noteId }),
			},
		}),
		describe: () => messages.message("mentionVaultNote"),
	};
	mentionType(self, VaultNoteMention, page);
}
