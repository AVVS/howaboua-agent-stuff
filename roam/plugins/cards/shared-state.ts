import {
	arr,
	bool,
	int,
	method,
	obj,
	Session,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { EntriesQuery } from "@earendil-works/pi-roam/v1/sessions";
import { cardsPlugin } from "./plugin.ts";

const MAX_ITEMS = 32;
export const SharedItems = arr(str({ min: 1, max: 120 }), {
	min: 1,
	max: MAX_ITEMS,
});
export const Snapshot = obj({ revision: int(), checked: arr(int()) });
export type Snapshot = Static<typeof Snapshot>;

export const SharedCard = cardsPlugin.remote("shared-card", {
	version: 1,
	params: {
		session: SessionId,
		conversation: ConversationKey,
		entry: int<NonNullable<EntriesQuery["minEntry"]>>({ min: 1 }),
	},
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { snapshot: Snapshot },
	methods: {
		setChecked: method(
			obj({ index: int({ min: 0, max: MAX_ITEMS - 1 }), checked: bool() }),
		),
	},
	ticks: { read: { gives: ["snapshot"] }, send: { gives: ["setChecked"] } },
});
