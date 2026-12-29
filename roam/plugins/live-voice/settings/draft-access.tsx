import { Pi, type WorkspaceId, type ThingId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	PickRow,
	useAction,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { DraftSettings } from "../contract.ts";
import { messages } from "./messages.ts";

export function DraftAccess({
	workspace,
	thing,
}: {
	workspace: WorkspaceId;
	thing: ThingId;
}) {
	const { t } = useMessages(messages);
	const place = useWorkspace(workspace, ["info"]);
	const channel = useHeld(DraftSettings, { workspace, thing }, [
		"options",
		"selected",
	]);
	const held = channel.kind === "ready" ? channel.held : undefined;
	const action = useAction(held);
	if (!held || place.kind !== "ready") return null;
	const { info } = place.held.data;
	const { selected, options } = held.data;
	const choices = options.map(({ provider, name }) => ({
		value: provider,
		label: !name
			? provider
			: options.some((item) => item.name === name && item.provider !== provider)
				? name + " · " + provider.slice(-8)
				: name,
	}));
	if (selected && !options.some((item) => item.provider === selected))
		choices.push({ value: selected, label: t("draftMissing") });
	return (
		<>
			<PickRow<string>
				presentation="dropdown"
				label={t(
					"draftEditors",
					info.kind === Pi.name ? t("draftGlobal") : info.name,
				)}
				description={t("draftScope")}
				options={[{ value: "", label: t("off") }, ...choices]}
				value={selected ?? ""}
				onPick={(value) =>
					void action.run((ctx) =>
						held.plain.share(value ? (value as ThingId) : null, ctx),
					)
				}
			/>
			{action.error && <ErrorLine text={action.error} />}
		</>
	);
}
