import { Button, Tabs } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	ErrorLine,
	useAction,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Post, TimelineTab } from "../contract.ts";
import { Composer } from "./composer.tsx";
import { useFeed, useFeedRevision } from "./context.tsx";
import { webMessages } from "./messages.ts";
import { PostCard } from "./post-card.tsx";
import { FeedHomeTabSlot, type HomeTab } from "./slots.ts";
import { TipIconButton } from "./tooltip-button.tsx";
import styles from "./feed.module.css";
import { messages } from "../messages.ts";

export function HomeView({
	tagFilter,
	workspaceFilter = null,
	showComposer = true,
	onClearTag,
}: {
	readonly tagFilter?: string;
	readonly workspaceFilter?: WorkspaceId | null;
	readonly showComposer?: boolean;
	readonly onClearTag?: () => void;
}) {
	const { t } = useMessages(webMessages);
	const { t: coreT } = useMessages(messages);
	const { api, apiHeld, feedVersion } = useFeed();
	const liveRevision = useFeedRevision();
	const {
		overlap: loadOverlap,
		pending: loadPending,
		error: loadError,
	} = useAction(apiHeld);

	const [tab, setTab] = usePageSlot(FeedHomeTabSlot, "main");
	const [posts, setPosts] = useState<Post[]>([]);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [initialLoaded, setInitialLoaded] = useState(false);
	const [latestAt, setLatestAt] = useState<number>(0);
	const [loadedRevision, setLoadedRevision] = useState<number | undefined>(
		undefined,
	);
	const [newCount, setNewCount] = useState(0);

	const sentinelRef = useRef<HTMLDivElement>(null);
	const reqSeq = useRef(0);

	const effectiveTab: TimelineTab = tagFilter
		? "tag"
		: workspaceFilter
			? "project"
			: tab;

	const fetchPage = useCallback(
		async (cursor: string | null) => {
			const seq = ++reqSeq.current;
			const res = await loadOverlap((ctx) =>
				api.timeline(
					{
						tab: effectiveTab,
						...(workspaceFilter ? { workspace: workspaceFilter } : {}),
						...(tagFilter ? { tag: tagFilter } : {}),
						...(cursor ? { before: cursor } : {}),
					},
					ctx,
				),
			);
			if (seq !== reqSeq.current || res.kind !== "done") return;
			const page = res.value;
			if (cursor) {
				setPosts((prev) => {
					const seen = new Set(prev.map((p) => p.id));
					return [...prev, ...page.posts.filter((p) => !seen.has(p.id))];
				});
			} else {
				setPosts(page.posts);
				setNewCount(0);
				setLoadedRevision(liveRevision);
			}
			setNextCursor(page.nextCursor);
			setLatestAt((prev) =>
				cursor ? Math.max(prev, page.latestAt) : page.latestAt,
			);
			setInitialLoaded(true);
		},
		[api, effectiveTab, liveRevision, loadOverlap, tagFilter, workspaceFilter],
	);

	useEffect(() => {
		setInitialLoaded(false);
		setNextCursor(null);
		setNewCount(0);
		void fetchPage(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [effectiveTab, tagFilter, workspaceFilter, feedVersion]);

	// Detect live updates via FeedApi.revision without jumping the timeline.
	useEffect(() => {
		if (!initialLoaded || liveRevision === undefined) return;
		if (loadedRevision === undefined) {
			setLoadedRevision(liveRevision);
			return;
		}
		if (liveRevision <= loadedRevision) return;
		let cancelled = false;
		void loadOverlap(async (ctx) => {
			const res = await api.timeline(
				{
					tab: effectiveTab,
					...(workspaceFilter ? { workspace: workspaceFilter } : {}),
					...(tagFilter ? { tag: tagFilter } : {}),
					limit: 30,
				},
				ctx,
			);
			if (cancelled) return;
			const newer = res.posts.filter((p) => p.createdAt > latestAt).length;
			if (newer > 0) setNewCount(newer);
		});
		return () => {
			cancelled = true;
		};
	}, [
		api,
		effectiveTab,
		initialLoaded,
		latestAt,
		liveRevision,
		loadOverlap,
		loadedRevision,
		tagFilter,
		workspaceFilter,
	]);

	// Infinite scroll sentinel.
	useEffect(() => {
		const node = sentinelRef.current;
		if (!node || !nextCursor || loadPending) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries[0]?.isIntersecting) {
					void fetchPage(nextCursor);
				}
			},
			{ rootMargin: "240px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [fetchPage, loadPending, nextCursor]);

	const handlePosted = (post: Post) => {
		setPosts((prev) => [post, ...prev.filter((p) => p.id !== post.id)]);
		setLatestAt((prev) => Math.max(prev, post.createdAt));
	};

	const handleDeleted = (postId: string) => {
		setPosts((prev) => prev.filter((p) => p.id !== postId));
	};

	return (
		<div className={styles["view"]}>
			<header className={styles["viewHeader"]}>
				{tagFilter ? (
					<div className={styles["filterBar"]}>
						<h1 className={styles["filterTitle"]}>#{tagFilter}</h1>
						{onClearTag ? (
							<TipIconButton label={t("clearFilter")} onClick={onClearTag}>
								<CloseIcon />
							</TipIconButton>
						) : null}
					</div>
				) : workspaceFilter ? (
					<div className={styles["filterBar"]}>
						<h1 className={styles["filterTitle"]}>{coreT("title")}</h1>
					</div>
				) : (
					<Tabs.Root
						className={styles["homeTabs"]}
						onValueChange={(value) => setTab(value as HomeTab)}
						value={tab}
					>
						<Tabs.List className={styles["homeTabsList"]}>
							<Tabs.Tab value="all">{coreT("forYou")}</Tabs.Tab>
							<Tabs.Tab value="following">{coreT("following")}</Tabs.Tab>
							<Tabs.Tab value="media">{coreT("media")}</Tabs.Tab>
							<Tabs.Indicator />
						</Tabs.List>
					</Tabs.Root>
				)}
			</header>

			{showComposer && !tagFilter ? (
				<div className={styles["composerWrap"]}>
					<Composer
						onPosted={handlePosted}
						persistDraft={!workspaceFilter}
						workspace={workspaceFilter}
					/>
				</div>
			) : null}

			{newCount > 0 ? (
				<div className={styles["newPostsBanner"]}>
					<Button
						density="compact"
						hierarchy="primary"
						onClick={() => void fetchPage(null)}
					>
						{coreT("newPosts", newCount)}
					</Button>
				</div>
			) : null}

			{loadError ? (
				<div className={styles["stateBox"]}>
					<ErrorLine text={loadError} />
				</div>
			) : null}

			{!initialLoaded && loadPending ? (
				<div className={styles["stateBox"]}>{t("loading")}</div>
			) : posts.length === 0 ? (
				<div className={styles["stateBox"]}>{coreT("empty")}</div>
			) : (
				<div>
					{posts.map((post) => (
						<PostCard key={post.id} onDeleted={handleDeleted} post={post} />
					))}
				</div>
			)}

			{nextCursor ? (
				<div className={styles["loadMoreBox"]} ref={sentinelRef}>
					<Button
						disabled={loadPending}
						hierarchy="secondary"
						onClick={() => void fetchPage(nextCursor)}
					>
						{loadPending ? t("loading") : t("loadMore")}
					</Button>
				</div>
			) : null}
		</div>
	);
}
