import {
	obj,
	oneOf,
	plugin,
	SessionId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { DocumentId } from "@earendil-works/pi-roam/v1/markdown-documents";

export const botPage = {
	identity: "me",
	members: "people",
	workingRules: "workingRules",
	curious: "curious",
} as const;
export type SharedPage = keyof typeof botPage;
export type ResidentPages = Record<SharedPage, DocumentId>;
export const AdoptPage = obj({
	session: SessionId,
	page: oneOf("identity", "members", "workingRules", "curious"),
	expected: DocumentId,
	replacement: DocumentId,
});
export type AdoptPage = Static<typeof AdoptPage>;

type CurrentPages = () => ResidentPages | undefined;
export const BotPages = plugin("howaboua.bots").registry<
	CurrentPages,
	CurrentPages
>("resident-pages", { version: 1 });
