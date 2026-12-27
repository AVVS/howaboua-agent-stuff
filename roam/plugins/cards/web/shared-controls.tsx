import {
	Checkbox,
	IconButton,
	Radio,
	SelectionControlAndLabel,
	Stack,
} from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type ParamsOf } from "@earendil-works/pi-roam/v1";
import {
	CheckIcon,
	ErrorLine,
	type Held,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useState } from "react";
import { messages } from "../messages.ts";
import type { CardData } from "../plugin.ts";
import { SharedCard } from "../shared-state.ts";
import styles from "./cards.module.css";

// Only these host controls can change shared data. The sealed page never sees it.
export function SharedControls({
	address,
	card: { shared, sharedChoice, sharedNumber },
}: {
	readonly address: ParamsOf<typeof SharedCard>;
	readonly card: Pick<CardData, "shared" | "sharedChoice" | "sharedNumber">;
}) {
	const { t } = useMessages(messages);
	const numberId = useId();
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
	async function change(
		write: (
			access: NonNullable<Held<typeof SharedCard>["can"]["send"]>,
		) => Promise<unknown>,
	) {
		if (!send || pending) return;
		setPending(true);
		setFailed(false);
		try {
			await write(send);
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		}
	}
	return (
		<Stack gap="small" align="stretch">
			{shared && (
				<fieldset className={styles["group"]}>
					<legend>{t("shared")}</legend>
					<Stack gap="xxSmall">
						{shared.map((label, index) => (
							<SelectionControlAndLabel
								key={label}
								control={
									<Checkbox.Root
										checked={snapshot.checked.includes(index)}
										disabled={!send}
										readOnly={pending}
										aria-busy={pending}
										onCheckedChange={(checked) =>
											void change((access) =>
												access.setChecked(
													{ index, checked },
													BACKGROUND_CONTEXT,
												),
											)
										}
									>
										<Checkbox.Indicator />
									</Checkbox.Root>
								}
							>
								{label}
							</SelectionControlAndLabel>
						))}
					</Stack>
				</fieldset>
			)}
			{sharedChoice && (
				<fieldset className={styles["group"]}>
					<legend>
						{t("choice")}: {sharedChoice.label}
					</legend>
					<Radio.Group
						aria-label={sharedChoice.label}
						disabled={!send}
						readOnly={pending}
						value={snapshot.choice === null ? "" : String(snapshot.choice)}
						onValueChange={(value) =>
							void change((access) =>
								access.setChoice({ index: Number(value) }, BACKGROUND_CONTEXT),
							)
						}
					>
						<Stack gap="xxSmall">
							{sharedChoice.options.map((label, index) => (
								<SelectionControlAndLabel
									key={label}
									control={
										<Radio.Root value={String(index)}>
											<Radio.Indicator />
										</Radio.Root>
									}
								>
									{label}
								</SelectionControlAndLabel>
							))}
						</Stack>
					</Radio.Group>
				</fieldset>
			)}
			{sharedNumber && (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						const value = Number(
							new FormData(event.currentTarget).get("value"),
						);
						void change((access) =>
							access.setNumber({ value }, BACKGROUND_CONTEXT),
						);
					}}
				>
					<fieldset className={styles["group"]}>
						<legend>{t("number")}</legend>
						<Stack direction="row" align="center" gap="xSmall" wrap="wrap">
							<label htmlFor={numberId}>{sharedNumber.label}</label>
							<input
								className={styles["number"]}
								key={`${snapshot.number}:${!!send}`}
								id={numberId}
								type="number"
								name="value"
								required
								disabled={!send}
								readOnly={pending}
								min={sharedNumber.min}
								max={sharedNumber.max}
								step={sharedNumber.step}
								defaultValue={snapshot.number ?? sharedNumber.initial}
							/>
							{send && (
								<IconButton
									type="submit"
									disabled={pending}
									title={t("save")}
									aria-label={t("save")}
								>
									<CheckIcon />
								</IconButton>
							)}
						</Stack>
					</fieldset>
				</form>
			)}
			{failed && <ErrorLine text={t("notSaved")} />}
		</Stack>
	);
}
