import {
	Checkbox,
	SelectionControlAndLabel,
	Stack,
} from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type ParamsOf } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { messages } from "../messages.ts";
import { SharedCard } from "../shared-state.ts";
import styles from "./cards.module.css";

// Only these host controls can change shared data. The sealed page never sees it.
export function SharedChecklist({
	address,
	items,
}: {
	readonly address: ParamsOf<typeof SharedCard>;
	readonly items: readonly string[];
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(SharedCard, address, ["snapshot"]);
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	if (hold.kind === "loading") return null;
	if (hold.kind !== "ready")
		return (
			<ErrorLine
				text={
					hold.kind === "failed" ? hold.error : (hold.why ?? t("unavailable"))
				}
			/>
		);
	const { snapshot } = hold.held.data;
	const send = hold.held.can.send;
	async function change(index: number, checked: boolean) {
		if (!send || pending) return;
		setPending(true);
		setFailed(false);
		try {
			await send.setChecked({ index, checked }, BACKGROUND_CONTEXT);
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		}
	}
	return (
		<fieldset className={styles["checklist"]}>
			<legend>{t("shared")}</legend>
			<Stack gap="xxSmall">
				{items.map((label, index) => (
					<SelectionControlAndLabel
						key={label}
						control={
							<Checkbox.Root
								checked={snapshot.checked.includes(index)}
								disabled={!send}
								readOnly={pending}
								aria-busy={pending}
								onCheckedChange={(checked) => void change(index, checked)}
							>
								<Checkbox.Indicator />
							</Checkbox.Root>
						}
					>
						{label}
					</SelectionControlAndLabel>
				))}
			</Stack>
			{failed && <ErrorLine text={t("notSaved")} />}
		</fieldset>
	);
}
