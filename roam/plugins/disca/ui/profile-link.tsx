import {
	idOf,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	inEffectOf,
	RowList,
	SmartToyIcon,
	useLinks,
	useMessages,
	useRolePlaces,
	useThing,
	useThings,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import { DiscaKind } from "../contract.ts";
import { settingsMessages } from "../messages.ts";

export function ProfileLink({
	workspace,
	sessionName,
	children,
}: {
	workspace: WorkspaceId;
	sessionName?: string;
	children?: ReactNode;
}) {
	const { t } = useMessages(settingsMessages);
	const links = useLinks();
	const list = useThings(workspace, { kind: DiscaKind });
	const row =
		list.kind === "ready" ? inEffectOf(list.rows, DiscaKind.name) : undefined;
	const hold = useThing(
		DiscaKind,
		workspace,
		row ? idOf(DiscaKind, row) : undefined,
		["home"],
	);
	if (
		!row ||
		hold.kind !== "ready" ||
		!hold.held.can.read ||
		hold.held.data.home !== (workspace as unknown as SessionId)
	)
		return children;
	return (
		<RowList>
			<ValueRow
				Icon={SmartToyIcon}
				label={t("profile")}
				value={sessionName ?? ""}
				onChoose={() =>
					links.open(
						{
							kind: "thing",
							workspace: row.from ?? workspace,
							thing: row.thing,
						},
						{ kind: "settings" },
					)
				}
			/>
		</RowList>
	);
}

// Only direct child chats can own a local override for this project.
// Check the effective Thing and its home before offering navigation.
export function ProjectProfiles({ workspace }: { workspace: WorkspaceId }) {
	const places = useRolePlaces(workspace, {});
	if (places.kind !== "ready") return null;
	return places.rows
		.filter(
			(row) =>
				row.kind === SessionWorkspace.name &&
				row.path.at(-2)?.workspace === workspace,
		)
		.map((row) => (
			<ProfileLink
				key={row.workspace}
				workspace={row.workspace}
				sessionName={row.name}
			/>
		));
}
