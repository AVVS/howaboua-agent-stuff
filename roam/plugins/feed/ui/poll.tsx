import {
	CheckIcon,
	ErrorLine,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { PollSpec } from "../contract.ts";
import { useFeed } from "./context.tsx";
import { webMessages } from "./messages.ts";
import styles from "./post.module.css";

export function PollView({
	postId,
	poll,
	counts: initialCounts,
	mine: initialMine,
}: {
	readonly postId: string;
	readonly poll: PollSpec;
	readonly counts?: Readonly<Record<string, number>>;
	readonly mine?: readonly string[];
}) {
	const { t } = useMessages(webMessages);
	const { api, apiHeld } = useFeed();
	const action = useAction(apiHeld);
	const [override, setOverride] = useState<{
		readonly postId: string;
		readonly counts: Readonly<Record<string, number>>;
		readonly mine: readonly string[];
	} | null>(null);

	const counts =
		override?.postId === postId ? override.counts : (initialCounts ?? {});
	const mine =
		override?.postId === postId ? override.mine : (initialMine ?? []);

	const total = Object.values(counts).reduce<number>(
		(sum, n) => sum + (typeof n === "number" ? n : 0),
		0,
	);
	const hasVoted = mine.length > 0;

	const vote = async (optionId: string) => {
		const nextOptions = poll.multi
			? mine.includes(optionId)
				? mine.filter((id) => id !== optionId)
				: [...mine, optionId]
			: mine.includes(optionId)
				? []
				: [optionId];

		const res = await action.overlap((ctx) =>
			api.votePoll({ postId, optionIds: nextOptions }, ctx),
		);
		if (res.kind === "done") {
			setOverride({ postId, counts: res.value.counts, mine: res.value.mine });
		}
	};

	return (
		<div className={styles["pollBox"]}>
			{poll.question ? (
				<div className={styles["pollQuestion"]}>{poll.question}</div>
			) : null}
			<div className={styles["pollOptions"]}>
				{poll.options.map((option) => {
					const count = counts[option.id] ?? 0;
					const pct = total > 0 ? Math.round((count / total) * 100) : 0;
					const selected = mine.includes(option.id);
					return (
						<button
							aria-pressed={selected}
							className={styles["pollOption"]}
							data-selected={selected || undefined}
							disabled={action.pending}
							key={option.id}
							onClick={() => void vote(option.id)}
							type="button"
						>
							{hasVoted ? (
								<span
									aria-hidden
									className={styles["pollBar"]}
									style={{ width: `${pct}%` }}
								/>
							) : null}
							<span className={styles["pollOptionLabel"]}>
								{selected ? <CheckIcon /> : null}
								<span>{option.label}</span>
							</span>
							{hasVoted ? (
								<span className={styles["pollPct"]}>{pct}%</span>
							) : null}
						</button>
					);
				})}
			</div>
			<div className={styles["pollMeta"]}>
				<span>{t("votes", total)}</span>
				{poll.multi ? <span>{t("multiSelect")}</span> : null}
			</div>
			{action.error ? <ErrorLine text={action.error} /> : null}
		</div>
	);
}
