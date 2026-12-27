import {
	ArrowBackIcon,
	ErrorLine,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import type { Post } from "../contract.ts";
import { Composer } from "./composer.tsx";
import { useFeed } from "./context.tsx";
import { webMessages } from "./messages.ts";
import { PostCard } from "./post-card.tsx";
import { TipIconButton } from "./tooltip-button.tsx";
import styles from "./feed.module.css";

export function ThreadView({ postId }: { readonly postId: string }) {
	const { t } = useMessages(webMessages);
	const { api, apiHeld, go } = useFeed();
	const {
		overlap: loadOverlap,
		pending: loadPending,
		error: loadError,
	} = useAction(apiHeld);

	const [parents, setParents] = useState<Post[]>([]);
	const [post, setPost] = useState<Post | null>(null);
	const [replies, setReplies] = useState<Post[]>([]);

	const loadThread = useCallback(async () => {
		const res = await loadOverlap((ctx) => api.thread({ postId }, ctx));
		if (res.kind === "done") {
			setParents(res.value.parents);
			setPost(res.value.post);
			setReplies(res.value.replies);
		}
	}, [api, loadOverlap, postId]);

	useEffect(() => {
		setParents([]);
		setPost(null);
		setReplies([]);
		void loadThread();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [postId]);

	return (
		<div className={styles["view"]}>
			<header className={styles["viewHeader"]}>
				<div className={styles["headerBackRow"]}>
					<TipIconButton
						label={t("back")}
						onClick={() => {
							if (window.history.length > 1) {
								window.history.back();
							} else {
								go({ kind: "home" });
							}
						}}
					>
						<ArrowBackIcon />
					</TipIconButton>
					<h1 className={styles["headerTitle"]}>{t("posts")}</h1>
				</div>
			</header>

			{loadError ? (
				<div className={styles["stateBox"]}>
					<ErrorLine text={loadError} />
				</div>
			) : null}

			{!post && loadPending ? (
				<div className={styles["stateBox"]}>{t("loading")}</div>
			) : post ? (
				<>
					{parents.map((parent, idx) => (
						<PostCard
							connectAbove={idx > 0}
							connectBelow
							key={parent.id}
							post={parent}
							variant="parent"
						/>
					))}

					<PostCard
						connectAbove={parents.length > 0}
						post={post}
						variant="hero"
					/>

					<div className={styles["composerWrap"]}>
						<Composer
							onPosted={(reply) => setReplies((prev) => [...prev, reply])}
							replyTo={post}
							workspace={post.workspace}
						/>
					</div>

					<div>
						{replies.map((reply) => (
							<PostCard
								key={reply.id}
								onDeleted={(id) =>
									setReplies((prev) => prev.filter((item) => item.id !== id))
								}
								post={reply}
							/>
						))}
					</div>
				</>
			) : null}
		</div>
	);
}
