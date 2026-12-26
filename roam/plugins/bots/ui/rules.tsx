import { Stack, TextArea } from "@earendil-works/elanor-react";
import {
	ActionRow,
	CheckIcon,
	RowHeading,
	RowNote,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { messages } from "../messages.ts";
import { NO_RULES } from "../tool-copy.ts";

/** What a person allows and forbids the bot. */
export function RulesSettings({
	rules,
	save,
	busy,
	shared = false,
}: {
	rules: string;
	/** Not given: read only. */
	save?: ((rules: string) => void) | undefined;
	busy: boolean;
	shared?: boolean;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string>();
	if (draft === rules) setDraft(undefined);
	const text = draft ?? rules;
	const label = t(shared ? "sharedRules" : "rules");
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowHeading>{label}</RowHeading>
			<TextArea
				aria-label={label}
				maxLength={8000}
				onChange={({ currentTarget }) => setDraft(currentTarget.value)}
				placeholder={shared ? "" : NO_RULES}
				readOnly={!save}
				rows={6}
				value={text}
			/>
			{shared ? null : <RowNote>{t("rulesNote")}</RowNote>}
			{save && text !== rules ? (
				<ActionRow
					disabled={busy}
					Icon={CheckIcon}
					label={t("save")}
					onChoose={() => save(text)}
				/>
			) : null}
		</Stack>
	);
}
