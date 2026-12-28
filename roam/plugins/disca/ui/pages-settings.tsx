import { Stack, TextArea } from "@earendil-works/elanor-react";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	DescriptionIcon,
	ErrorLine,
	InputRow,
	RowHeading,
	RowList,
	RowNote,
	useAction,
	useLinks,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useState } from "react";
import { DISCA_PAGES, type DiscaPages } from "../contract.ts";
import { settingsMessages } from "../messages.ts";
import { hasPages } from "../pages.ts";
import type { Configure } from "./surroundings.ts";

export function HardRulesSection({
	rules,
	locked,
	onChange,
}: {
	readonly rules: string;
	readonly locked: boolean;
	readonly onChange: (value: string) => void;
}) {
	const { t } = useMessages(settingsMessages);
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowHeading>{t("hardRules")}</RowHeading>
			<TextArea
				aria-label={t("hardRules")}
				readOnly={locked}
				rows={6}
				onChange={(event) => onChange(event.currentTarget.value)}
				value={rules}
			/>
			<RowNote>{t("hardRulesNote")}</RowNote>
		</Stack>
	);
}

export function PagesSection({
	pages,
	workspace,
	home,
	name,
	locked,
	configure,
}: {
	readonly pages: DiscaPages;
	readonly workspace: WorkspaceId;
	readonly home: SessionId | null;
	readonly name: string;
	readonly locked: boolean;
	readonly configure: Configure | undefined;
}) {
	const { t } = useMessages(settingsMessages);
	const links = useLinks();
	if (hasPages(pages)) {
		const place = (home as unknown as WorkspaceId) ?? workspace;
		return (
			<Stack align="stretch" gap="xxSmall">
				<RowHeading>{t("pagesHeading")}</RowHeading>
				<RowList>
					{DISCA_PAGES.filter((page) => Boolean(pages[page])).map((page) => (
						<ActionRow
							Icon={DescriptionIcon}
							href={links.href({
								kind: "thing",
								workspace: place,
								thing: pages[page],
							})}
							key={page}
							label={t(`page_${page}`)}
						/>
					))}
				</RowList>
				<RowNote>{t("pagesNote")}</RowNote>
			</Stack>
		);
	}
	if (locked || !home || !configure) return null;
	return <ImportDiskPages session={home} name={name} configure={configure} />;
}

function ImportDiskPages({
	session,
	name,
	configure,
}: {
	readonly session: SessionId;
	readonly name: string;
	readonly configure: Configure;
}) {
	const { t } = useMessages(settingsMessages);
	const where = useConversationLocation(session, undefined);
	const detected = where.kind === "ready" ? (where.chosen?.folder ?? "") : "";
	const [typed, setTyped] = useState<string>();
	const [result, setResult] = useState<{ imported: number; skipped: number }>();
	const action = useAction(configure);
	const folder = typed ?? detected;
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowHeading>{t("importPagesHeading")}</RowHeading>
			<RowList>
				<InputRow
					label={t("importPagesFolder")}
					placeholder="/home/me/disca"
					value={folder}
					onChange={(value) => {
						setTyped(value);
						setResult(undefined);
					}}
				/>
				<ActionRow
					disabled={action.pending || !folder.trim()}
					label={t("importPagesAction")}
					onChoose={() =>
						void action.run(async (ctx) => {
							const out = await configure.importDiskPages(
								{ session, folder: folder.trim() },
								ctx,
							);
							setResult({
								imported: out.imported.length,
								skipped: out.skipped.length,
							});
						})
					}
				/>
				<ActionRow
					disabled={action.pending}
					label={t("importPagesStart")}
					onChoose={() =>
						void action.run(async (ctx) => {
							await configure.ensurePages({ session, name }, ctx);
						})
					}
				/>
				{result === undefined ? null : (
					<ValueRow
						label={t("importPagesDone", result.imported, result.skipped)}
						value=""
					/>
				)}
			</RowList>
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
			<RowNote>{t("importPagesNote")}</RowNote>
		</Stack>
	);
}
