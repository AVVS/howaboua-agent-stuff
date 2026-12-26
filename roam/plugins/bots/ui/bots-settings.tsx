import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ErrorLine,
	NotAvailable,
	RowHeading,
	RowList,
	RowSheet,
	SmartToyIcon,
	useAction,
	useHeld,
	useLinks,
	useLocate,
	useMessages,
	useNames,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { BotsSettings } from "../contract.ts";
import { messages } from "../messages.ts";
import { placeOf } from "../place.ts";
import { RulesSettings } from "./rules.tsx";

export function BotsSettingsRow() {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	return (
		<>
			<ValueRow
				Icon={SmartToyIcon}
				label={t("bots")}
				onChoose={() => setOpen(true)}
			/>
			{open ? (
				<RowSheet
					Icon={SmartToyIcon}
					line={undefined}
					title={t("bots")}
					onClose={() => setOpen(false)}
				>
					{() => <Settings />}
				</RowSheet>
			) : null}
		</>
	);
}

function Settings() {
	const { t } = useMessages(messages);
	const hold = useHeld(BotsSettings, {}, ["rules", "bots"]);
	const action = useAction();
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return <NotAvailable />;
	const {
		plain,
		data: { rules, bots },
	} = hold.held;
	return (
		<>
			<RulesSettings
				shared
				rules={rules}
				busy={action.pending}
				save={(next) =>
					void action.run((ctx) => plain.setRules({ rules: next }, ctx))
				}
			/>
			{action.error ? <ErrorLine text={action.error} /> : null}
			{bots.length ? (
				<>
					<RowHeading>{t("bots")}</RowHeading>
					<RowList>
						{bots.map((bot) => (
							<BotSettingsLink key={bot.thing} {...bot} />
						))}
					</RowList>
				</>
			) : null}
		</>
	);
}

function BotSettingsLink({
	session,
	name,
	thing,
}: {
	session: SessionId;
	name: string;
	thing: ThingId;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const names = useNames();
	const workspace = placeOf(session);
	const located = useLocate({ kind: "workspace", workspace });
	const project =
		located.kind === "ready"
			? located.path.findLast((part) => part.kind === Project.name)
			: undefined;
	return (
		<ValueRow
			Icon={SmartToyIcon}
			label={name || t("newBotChat")}
			description={
				project ? (
					<span style={{ overflowWrap: "anywhere" }}>
						{names.place(project.kind, project.name)}
					</span>
				) : undefined
			}
			href={links.href(
				{ kind: "thing", workspace, thing },
				{ kind: "settings" },
			)}
		/>
	);
}
