import {
	plugin,
	type Context,
	type WorkspaceId,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { DocumentId } from "@earendil-works/pi-roam/v1/markdown-documents";
import type { ComponentType, ReactNode } from "react";

import type { AdoptPage, ResidentPages } from "./page-contract.ts";
export type BotProfileData = {
	pages: ResidentPages & { decisions: DocumentId };
	adopt: (input: AdoptPage, context: Context) => Promise<unknown>;
};
export type ProfileProps = {
	session: SessionId;
	readOnly: boolean;
	naps: boolean;
	children: (bot?: BotProfileData) => ReactNode;
};
type ProfileLink = ComponentType<{
	workspace: WorkspaceId;
	children: ReactNode;
}>;
/** Disca supplies the route. Bots supplies only the controls the viewer may use. */
export const ResidentProfile = plugin("howaboua.bots").registry<
	ProfileLink,
	{ Link: ProfileLink; Profile: ComponentType<ProfileProps> } | undefined
>("profile", { version: 1 });
