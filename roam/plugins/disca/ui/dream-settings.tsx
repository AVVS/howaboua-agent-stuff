import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useMe,
	useMessages,
	useWatch,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useState } from "react";
import { settingsMessages } from "../messages.ts";
import type { Configure } from "./surroundings.ts";

export function DreamSettings({
	session,
	configure,
}: {
	session: SessionId;
	configure: Configure;
}) {
	const { t } = useMessages(settingsMessages);
	const enabled = useWatch(configure.dreamPages);
	const action = useAction(configure);
	const me = useMe();
	return (
		<>
			<RowList>
				<SwitchRow
					label={t("dreamPages")}
					description={t("dreamPagesNote")}
					checked={!!enabled}
					disabled={enabled === undefined || action.pending}
					onChange={(enabled) =>
						void action.run((ctx) =>
							configure.setDreamPages({ session, enabled }, ctx),
						)
					}
				/>
			</RowList>
			{action.error ? <ErrorLine text={action.error} /> : null}
			{enabled && me?.kind === "person" && me.owner ? (
				<DreamImport session={session} configure={configure} />
			) : null}
		</>
	);
}

function DreamImport({
	session,
	configure,
}: {
	session: SessionId;
	configure: Configure;
}) {
	const { t } = useMessages(settingsMessages);
	const where = useConversationLocation(session, undefined);
	const [typed, setTyped] = useState<string>();
	const [result, setResult] = useState<{ imported: number; skipped: number }>();
	const action = useAction(configure);
	const folder =
		typed ?? (where.kind === "ready" ? (where.chosen?.folder ?? "") : "");
	return (
		<details>
			<summary style={{ cursor: "pointer" }}>{t("importDreams")}</summary>
			<RowNote>{t("importDreamsNote")}</RowNote>
			<RowList>
				<InputRow
					label={t("importPagesFolder")}
					value={folder}
					onChange={(value) => {
						setTyped(value);
						setResult(undefined);
					}}
				/>
				<ActionRow
					label={t("copyDreams")}
					disabled={action.pending || !folder.trim()}
					onChoose={() =>
						void action.run(async (ctx) => {
							setResult(undefined);
							setResult(
								await configure.importDreams(
									{ session, folder: folder.trim() },
									ctx,
								),
							);
						})
					}
				/>
				{result ? (
					<ValueRow
						label={t("importPagesDone", result.imported, result.skipped)}
						value=""
					/>
				) : null}
			</RowList>
			{action.error ? <ErrorLine text={action.error} /> : null}
		</details>
	);
}
