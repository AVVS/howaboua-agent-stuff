import {
	arr,
	bool,
	method,
	num,
	obj,
	Session,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

import { streamingToolkitPlugin } from "./plugin.ts";

export const socialEmoji = ["❤️", "😂", "🔥", "👏", "🤯", "🫡"];

export const SocialTaps = streamingToolkitPlugin.remote("social-taps", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		canTap: bool(),
		totals: arr(obj({ entry: str(), emoji: str(), count: num() })),
	},
	methods: { tap: method(obj({ entry: str(), emoji: str() }), bool()) },
	ticks: {
		read: { gives: ["canTap", "totals", "tap"] },
		// Mirror Send for the worker's exclusion check only.
		send: { gives: [] },
	},
});
