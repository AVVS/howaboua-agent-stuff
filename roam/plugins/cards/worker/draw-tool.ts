import {
	agentTool,
	arr,
	described,
	obj,
	opt,
	str,
} from "@earendil-works/pi-roam/v1";
import type { ConversationId, Tx } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CardsKind } from "../contract.ts";
import { MAX_REFS } from "../entities.ts";
import { CardShown, GuideRead } from "../plugin.ts";
import { SharedItems } from "../shared-state.ts";
import { checkCard } from "./check-card.ts";
import { bindEntities, entityGuide } from "./entities.ts";
import { asPart, guideFor, type Part } from "./guide.ts";
import { cardData, imageGuide } from "./images.ts";
import {
	CARD,
	DRAW,
	DRAWN,
	PARTS,
	refused,
	unknownParts,
} from "./tool-copy.ts";

export const DRAW_TOOL = agentTool(CardsKind.name, "draw");
const PAGE = 32;

export const drawTool = defineTool({
	name: DRAW_TOOL,
	description: DRAW,
	parameters: obj({
		parts: opt(described(arr(str()), PARTS)),
		card: opt(described(str({ min: 1, max: 60_000 }), CARD)),
		refs: opt(arr(str(), { min: 1, max: MAX_REFS })),
		shared: opt(SharedItems),
	}),
	structuredOutputSchema: str(),
	async execute({ card, parts, refs, shared }, api, context) {
		if (card !== undefined) {
			const problems = checkCard(card);
			const labels = shared?.map((label) => label.trim());
			if (
				labels &&
				(labels.includes("") || new Set(labels).size !== labels.length)
			)
				problems.push("Use distinct, nonblank shared checklist labels.");
			const shown = problems.length === 0;
			const read = await api.commit(async (tx) => {
				if (!shown) return (await guideRead(tx, api.conversationId)).any;
				const data = await cardData(tx, api.conversationId, card);
				if (refs) data.refs = await bindEntities(tx, api.conversationId, refs);
				if (labels) data.shared = labels;
				await tx.appendEntry(CardShown, api.conversationId, { data });
				return true;
			}, context);
			if (!shown) throw new Error(refused(problems, !read));
			return answered(DRAWN);
		}
		if (refs || shared)
			throw new Error("refs and shared go with card, not parts");
		if (!parts) throw new Error("parts or card required");
		const asked: Part[] = [];
		const unknown: string[] = [];
		for (const name of parts) {
			const part = asPart(name);
			if (part) asked.push(part);
			else if (part === undefined) unknown.push(name);
		}
		if (unknown.length) throw new Error(unknownParts(unknown));
		const text = await api.commit(async (tx) => {
			const read = await guideRead(tx, api.conversationId);
			const guide = [guideFor(asked, read)];
			if (asked.includes("Image"))
				guide.push(await imageGuide(tx, api.conversationId));
			if (asked.includes("Entity"))
				guide.push(await entityGuide(tx, api.conversationId));
			await tx.appendEntry(GuideRead, api.conversationId, {
				data: { parts: asked },
			});
			return guide.join("\n");
		}, context);
		return answered(text);
	},
});

/** What the guide told the agent since its context last started over. */
async function guideRead(tx: Tx, conversationId: ConversationId) {
	const parts = new Set<string>();
	let any = false;
	let page = await tx.scanEntries({ conversationId }, PAGE);
	for (;;) {
		for (const entry of page.items) {
			if (GuideRead.is(entry)) {
				any = true;
				for (const part of entry.data.parts) parts.add(part);
			}
			if (entry.head) return { any, parts };
		}
		if (!page.next) return { any, parts };
		page = await tx.scanEntries({ conversationId }, PAGE, page.next);
	}
}
