import {
	ActionRow,
	ErrorLine,
	NotAvailable,
	RowHeading,
	RowList,
	RowSheet,
	SmartToyIcon,
	useAction,
	useHeld,
	useLinks,
	useMessages,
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
	const links = useLinks();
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
						{bots.map(({ session, name, thing }) => (
							<ActionRow
								key={thing}
								Icon={SmartToyIcon}
								label={name || t("newBotChat")}
								href={links.href(
									{ kind: "thing", workspace: placeOf(session), thing },
									{ kind: "settings" },
								)}
							/>
						))}
					</RowList>
				</>
			) : null}
		</>
	);
}
