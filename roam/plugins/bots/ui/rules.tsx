import { Stack, TextArea } from "@earendil-works/elanor-react";
import type { InputOf } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	CheckIcon,
	ErrorLine,
	type MakeProps,
	RowHeading,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { BotRulesKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { NO_RULES } from "../tool-copy.ts";

/** What a person allows and forbids the bot. */
export function RulesSettings({
	rules,
	save,
	busy,
	place = false,
}: {
	rules: string;
	/** Not given: read only. */
	save?: ((rules: string) => void) | undefined;
	busy: boolean;
	place?: boolean;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string>();
	if (draft === rules) setDraft(undefined);
	const text = draft ?? rules;
	const label = t("rules");
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowHeading>{label}</RowHeading>
			<TextArea
				aria-label={label}
				maxLength={8000}
				onChange={({ currentTarget }) => setDraft(currentTarget.value)}
				placeholder={place ? "" : NO_RULES}
				readOnly={!save}
				rows={6}
				value={text}
			/>
			<RowNote>{t(place ? "placeHardRulesNote" : "rulesNote")}</RowNote>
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

/** Make form for place-inheritable `BotRulesKind`. */
export function MakeBotRules({
	onState,
	blocked,
}: MakeProps<InputOf<typeof BotRulesKind>>) {
	const { t } = useMessages(messages);
	const [rules, setRules] = useState("");
	useMakeState(onState, () => ({ kind: "ready", input: { rules } }), [rules]);
	return (
		<Stack align="stretch" gap="xxSmall">
			<TextArea
				aria-label={t("rules")}
				disabled={blocked}
				maxLength={8000}
				onChange={({ currentTarget }) => setRules(currentTarget.value)}
				rows={6}
				value={rules}
			/>
			<RowNote>{t("placeHardRulesNote")}</RowNote>
		</Stack>
	);
}

/** Settings screen for place-inheritable `BotRulesKind`. */
export function BotRulesSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof BotRulesKind>) {
	const rules = useWatch(held.can.read?.rules);
	const configure = readOnly ? undefined : held.can.configure;
	const action = useAction(held);
	if (rules === undefined) return null;
	return (
		<Stack align="stretch" gap="xxSmall">
			<RulesSettings
				busy={action.pending}
				place
				rules={rules}
				save={
					configure
						? (next) =>
								void action.run((ctx) =>
									configure.setRules({ rules: next }, ctx),
								)
						: undefined
				}
			/>
			{action.error ? <ErrorLine text={action.error} /> : null}
		</Stack>
	);
}
