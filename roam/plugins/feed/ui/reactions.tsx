import { Popover } from "@earendil-works/elanor-react";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { ReactionSummary } from "../contract.ts";
import { useFeed } from "./context.tsx";
import { formatCount } from "./format.ts";
import { HeartFilledIcon, HeartIcon, SmilePlusIcon } from "./icons.tsx";
import { webMessages } from "./messages.ts";
import styles from "./post.module.css";
import { TipIconButton } from "./tooltip-button.tsx";

const REACTION_PALETTE = [
	"❤️",
	"🔥",
	"👀",
	"🎉",
	"🚀",
	"🤯",
	"😂",
	"👍",
] as const;

export function useReactionControls({
	postId,
	reactions: initialReactions,
}: {
	readonly postId: string;
	readonly reactions: readonly ReactionSummary[];
}) {
	const { t } = useMessages(webMessages);
	const { api, apiHeld } = useFeed();
	const action = useAction(apiHeld);
	const [override, setOverride] = useState<{
		readonly postId: string;
		readonly base: readonly ReactionSummary[];
		readonly reactions: readonly ReactionSummary[];
	} | null>(null);
	const [pickerOpen, setPickerOpen] = useState(false);

	const reactions =
		override?.postId === postId && override.base === initialReactions
			? override.reactions
			: initialReactions;

	const toggle = async (emoji: string) => {
		setPickerOpen(false);
		const res = await action.overlap((ctx) =>
			api.toggleReact({ postId, emoji }, ctx),
		);
		if (res.kind === "done") {
			setOverride({
				postId,
				base: initialReactions,
				reactions: res.value.reactions,
			});
		}
	};

	const heart = reactions.find((r) => r.emoji === "❤️");
	const heartMine = heart?.mine ?? false;
	const otherReactions = reactions.filter(
		(r) => r.emoji !== "❤️" && r.count > 0,
	);

	return {
		heartButton: (
			<span className={styles["actionGroup"]}>
				<TipIconButton
					aria-pressed={heartMine}
					className={heartMine ? styles["actionLiked"] : undefined}
					label={t("like")}
					onClick={() => void toggle("❤️")}
				>
					{heartMine ? <HeartFilledIcon size={17} /> : <HeartIcon size={17} />}
				</TipIconButton>
				{heart && heart.count > 0 ? (
					<span className={styles["actionCount"]}>
						{formatCount(heart.count)}
					</span>
				) : null}
			</span>
		),
		pickerButton: (
			<Popover.Root onOpenChange={setPickerOpen} open={pickerOpen}>
				<Popover.Trigger
					aria-label={t("react")}
					className={styles["bareIconTrigger"]}
					title={t("react")}
				>
					<SmilePlusIcon size={17} />
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner side="top" sideOffset={6}>
						<Popover.Popup className={styles["emojiPicker"]}>
							{REACTION_PALETTE.map((emoji) => {
								const active = reactions.some(
									(r) => r.emoji === emoji && r.mine,
								);
								return (
									<button
										aria-pressed={active}
										className={styles["emojiChoice"]}
										data-active={active || undefined}
										key={emoji}
										onClick={() => void toggle(emoji)}
										type="button"
									>
										{emoji}
									</button>
								);
							})}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		),
		pills:
			otherReactions.length > 0 ? (
				<div className={styles["reactionPills"]}>
					{otherReactions.map((r) => (
						<button
							aria-pressed={r.mine}
							className={styles["reactionPill"]}
							data-active={r.mine || undefined}
							key={r.emoji}
							onClick={() => void toggle(r.emoji)}
							type="button"
						>
							<span>{r.emoji}</span>
							<span>{formatCount(r.count)}</span>
						</button>
					))}
				</div>
			) : null,
	};
}
