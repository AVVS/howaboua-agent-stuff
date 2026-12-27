import { Button } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	ErrorLine,
	PersonAddIcon,
	ReplyIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Notification } from "../contract.ts";
import { ActorAvatar } from "./avatar.tsx";
import { useFeed, useFeedRevision } from "./context.tsx";
import { formatRelativeTime } from "./format.ts";
import {
	HeartFilledIcon,
	QuoteIcon,
	RepostIcon,
	SparkleIcon,
} from "./icons.tsx";
import { webMessages } from "./messages.ts";
import { EmbeddedNavActions } from "./nav.tsx";
import styles from "./feed.module.css";
import { messages } from "../messages.ts";

function notificationIcon(kind: Notification["kind"]) {
	switch (kind) {
		case "mention":
			return <SparkleIcon size={16} />;
		case "reply":
			return <ReplyIcon />;
		case "quote":
			return <QuoteIcon size={16} />;
		case "repost":
			return <RepostIcon size={16} />;
		case "react":
			return <HeartFilledIcon size={16} />;
		case "follow":
			return <PersonAddIcon />;
	}
}

export function NotificationsView() {
	const { t } = useMessages(webMessages);
	const { t: coreT } = useMessages(messages);
	const { api, apiHeld, unreadCount, openPost, openProfile } = useFeed();
	const liveRevision = useFeedRevision();
	const {
		overlap: loadOverlap,
		pending: loadPending,
		error: loadError,
	} = useAction(apiHeld);
	const { overlap: syncOverlap } = useAction(apiHeld);
	const { overlap: markOverlap, pending: markPending } = useAction(apiHeld);

	const [items, setItems] = useState<Notification[]>([]);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [loaded, setLoaded] = useState(false);
	const autoMarkedRevRef = useRef<number>(-1);

	const clearAllUnread = useCallback(async () => {
		const res = await markOverlap((ctx) => api.markNotificationsRead({}, ctx));
		if (res.kind === "done") {
			setItems((prev) => prev.map((item) => ({ ...item, read: true })));
		}
	}, [api, markOverlap]);

	const fetchPage = useCallback(
		async (cursor: string | null, silent = false) => {
			const runner = silent ? syncOverlap : loadOverlap;
			const res = await runner((ctx) =>
				api.notifications({ ...(cursor ? { before: cursor } : {}) }, ctx),
			);
			if (res.kind !== "done") return;
			setItems((prev) =>
				cursor
					? [
							...prev,
							...res.value.items.filter(
								(n) => !prev.some((existing) => existing.id === n.id),
							),
						]
					: res.value.items,
			);
			setNextCursor(res.value.nextCursor);
			setLoaded(true);
		},
		[api, loadOverlap, syncOverlap],
	);

	useEffect(() => {
		void fetchPage(null, loaded);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [unreadCount, liveRevision]);

	// Opening Notifications clears the unread badge immediately (like X).
	useEffect(() => {
		const hasUnread = unreadCount > 0 || items.some((item) => !item.read);
		if (!loaded || !hasUnread) return;
		const revKey = liveRevision ?? 0;
		if (autoMarkedRevRef.current === revKey && unreadCount === 0) return;
		autoMarkedRevRef.current = revKey;
		void clearAllUnread();
	}, [clearAllUnread, items, liveRevision, loaded, unreadCount]);

	const markAllRead = () => clearAllUnread();

	const labelFor = (kind: Notification["kind"]) => {
		switch (kind) {
			case "mention":
				return t("notifMention");
			case "reply":
				return t("notifReply");
			case "quote":
				return t("notifQuote");
			case "repost":
				return t("notifRepost");
			case "react":
				return t("notifReact");
			case "follow":
				return t("notifFollow");
		}
	};

	return (
		<div className={styles["view"]}>
			<header className={styles["viewHeader"]}>
				<div className={styles["headerSplitRow"]}>
					<h1 className={styles["headerTitle"]}>{coreT("notifications")}</h1>
					<div className={styles["headerRightGroup"]}>
						{items.some((item) => !item.read) ? (
							<Button
								density="compact"
								disabled={markPending}
								hierarchy="tertiary"
								iconStart={<CheckIcon />}
								onClick={() => void markAllRead()}
							>
								{t("markAllRead")}
							</Button>
						) : null}
						<EmbeddedNavActions />
					</div>
				</div>
			</header>

			{loadError ? (
				<div className={styles["stateBox"]}>
					<ErrorLine text={loadError} />
				</div>
			) : null}

			{!loaded && loadPending ? (
				<div className={styles["stateBox"]}>{t("loading")}</div>
			) : items.length === 0 ? (
				<div className={styles["stateBox"]}>{t("noNotifications")}</div>
			) : (
				<div>
					{items.map((item) => (
						<button
							className={styles["notifRow"]}
							data-unread={!item.read || undefined}
							key={item.id}
							onClick={() => {
								if (!item.read) {
									setItems((prev) =>
										prev.map((n) =>
											n.id === item.id ? { ...n, read: true } : n,
										),
									);
									void markOverlap((ctx) =>
										api.markNotificationsRead({ upTo: item.id }, ctx),
									);
								}
								if (item.postId) {
									openPost(item.postId);
								} else {
									openProfile(item.actor.id);
								}
							}}
							type="button"
						>
							<span className={styles["notifIcon"]} data-kind={item.kind}>
								{notificationIcon(item.kind)}
							</span>
							<div className={styles["notifBody"]}>
								<div className={styles["notifHead"]}>
									<ActorAvatar actor={item.actor} size={26} />
									<span className={styles["notifName"]}>{item.actor.name}</span>
									<span className={styles["notifAction"]}>
										{labelFor(item.kind)}
									</span>
									<span className={styles["notifTime"]}>
										{formatRelativeTime(item.createdAt)}
									</span>
								</div>
								{item.postExcerpt ? (
									<div className={styles["notifExcerpt"]}>
										{item.postExcerpt}
									</div>
								) : null}
							</div>
							{!item.read ? <span className={styles["unreadDot"]} /> : null}
						</button>
					))}
				</div>
			)}

			{nextCursor ? (
				<div className={styles["loadMoreBox"]}>
					<Button
						disabled={loadPending}
						hierarchy="secondary"
						onClick={() => void fetchPage(nextCursor)}
					>
						{t("loadMore")}
					</Button>
				</div>
			) : null}
		</div>
	);
}
