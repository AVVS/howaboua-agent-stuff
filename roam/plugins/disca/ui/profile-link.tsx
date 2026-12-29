import {
	idOf,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type WholeHold,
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

type ProfileProps = {
	workspace: WorkspaceId;
	sessionName?: string;
	children?: ReactNode;
};
type ProfileRow =
	ReturnType<typeof useThings> extends WholeHold<infer Row> ? Row : never;

export function ProfileLink(props: ProfileProps) {
	const list = useThings(props.workspace, { kind: DiscaKind });
	if (list.kind !== "ready") return props.children;
	// Mirror worker.ts: the nearest readable home wins, even under a blank override.
	return list.rows.reduce<ReactNode>(
		(fallback, row) =>
			row.letIn && !row.hidden && row.kind === DiscaKind.name ? (
				<HomeLink {...props} key={row.thing} row={row}>
					{fallback}
				</HomeLink>
			) : (
				fallback
			),
		props.children,
	);
}

function HomeLink({
	workspace,
	sessionName,
	children,
	row,
}: ProfileProps & { row: ProfileRow }) {
	const { t } = useMessages(settingsMessages);
	const links = useLinks();
	const hold = useThing(DiscaKind, workspace, idOf(DiscaKind, row), ["home"]);
	if (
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

export function ProjectProfiles({ workspace }: { workspace: WorkspaceId }) {
	const places = useRolePlaces(workspace, {});
	if (places.kind !== "ready") return null;
	if (
		places.rows.some(
			(row) =>
				row.workspace === workspace && row.kind === SessionWorkspace.name,
		)
	)
		return <ProfileLink workspace={workspace} />;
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
