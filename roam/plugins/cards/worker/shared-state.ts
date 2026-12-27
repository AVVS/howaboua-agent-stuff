import {
	forbidden,
	invalid,
	keyed,
	method,
	obj,
	str,
	int,
	bool,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { cardsPlugin, CardShown, type RoamFacetHost } from "../plugin.ts";
import { SharedCard, Snapshot } from "../shared-state.ts";

const Checklists = cardsPlugin.document("checklists", {
	schema: Snapshot,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): Snapshot => ({ revision: 0, checked: [] }),
	checkpointWhen: () => true,
});

const Store = cardsPlugin.local("checklist-store", {
	version: 1,
	params: {},
	members: {
		snapshots: keyed(Snapshot),
		setChecked: method(obj({ key: str(), index: int(), checked: bool() })),
	},
});

export function serveSharedCards(host: RoamFacetHost) {
	host.serve(Store, (_params, self) => {
		const snapshots = self.document(Checklists);
		return {
			snapshots,
			setChecked: async ({ key, index, checked }, ctx) => {
				await snapshots.change(
					key,
					(draft) => {
						const at = draft.checked.indexOf(index);
						const wasChecked = at >= 0;
						if (checked === wasChecked) return;
						if (checked) draft.checked.push(index);
						else draft.checked.splice(at, 1);
						draft.revision++;
					},
					ctx,
				);
				return null;
			},
		};
	});

	host.serve(
		SharedCard,
		({ session, conversation, entry }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const store = self.get(Store, {});
			const key = [session, conversation, entry].join(":");
			const snapshot = store.snapshots.at(key);
			return {
				snapshot: () => snapshot,
				setChecked: async ({ index, checked }, ctx) => {
					if (ctx.principal?.kind !== "person")
						throw forbidden("Only people can edit a shared checklist.");
					const current = await until(
						harness,
						(value) => value !== undefined,
						ctx,
					);
					const found = await current?.durable.conversation(
						conversationId(conversation),
						ctx,
					);
					const page = await found?.entries(
						{ minEntryId: entry, maxEntryId: entry },
						1,
						undefined,
						ctx,
					);
					const card = page?.items[0];
					if (
						!card ||
						!CardShown.is(card) ||
						card.data.shared?.[index] === undefined
					)
						throw invalid("args", "No shared checklist item here.");
					return store.setChecked({ key, index, checked }, ctx);
				},
			};
		},
		{ admit: admitBySessionAccess(SharedCard) },
	);
}
