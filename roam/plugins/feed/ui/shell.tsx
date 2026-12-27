import { ImageViewer, Tooltip } from "@earendil-works/elanor-react";
import {
	type AppProps,
	ErrorLine,
	NotAvailable,
	Settings,
	useHeld,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { FeedApi } from "../contract.ts";
import { BookmarksView } from "./bookmarks-view.tsx";
import { ComposeSheet } from "./compose-sheet.tsx";
import { type ComposeMode, FeedProvider, NO_READ } from "./context.tsx";
import { ExploreView } from "./explore-view.tsx";
import { HomeView } from "./home-view.tsx";
import { webMessages } from "./messages.ts";
import { DesktopNav, PhoneBottomBar } from "./nav.tsx";
import { NotificationsView } from "./notifications-view.tsx";
import { ProfileView } from "./profile-view.tsx";
import { RightRail } from "./right-rail.tsx";
import type { FeedRoute } from "./route.ts";
import { ThreadView } from "./thread-view.tsx";
import styles from "./feed.module.css";

function FeedRouteContent({
	route,
	go,
}: {
	readonly route: FeedRoute;
	readonly go: (route: FeedRoute) => void;
}) {
	switch (route.kind) {
		case "home":
			return <HomeView />;
		case "tag":
			return (
				<HomeView
					onClearTag={() => go({ kind: "home" })}
					tagFilter={route.tag}
				/>
			);
		case "notifications":
			return <NotificationsView />;
		case "explore":
			return <ExploreView />;
		case "bookmarks":
			return <BookmarksView />;
		case "post":
			return <ThreadView postId={route.postId} />;
		case "profile":
			return <ProfileView actorId={route.actorId} />;
		case "settings":
			return null;
	}
}

function FeedImageViewer({
	viewer,
}: {
	readonly viewer: ReturnType<typeof ImageViewer.createHandle>;
}) {
	const { t } = useMessages(webMessages);
	return (
		<ImageViewer.Root handle={viewer}>
			<ImageViewer.Popup
				label={(index, count) => `${index + 1} / ${count}`}
				zoom={{}}
			>
				<ImageViewer.Close aria-label={t("close")} />
				<ImageViewer.Previous aria-label={t("back")} />
				<ImageViewer.Next aria-label={t("showMore")} />
				<ImageViewer.Picture />
				<ImageViewer.Count />
				<ImageViewer.Zoom />
				<ImageViewer.Actions>
					<ImageViewer.Download />
				</ImageViewer.Actions>
			</ImageViewer.Popup>
		</ImageViewer.Root>
	);
}

export function FeedAppView({ focus, route }: AppProps<FeedRoute>) {
	const hold = useHeld(FeedApi, {}, NO_READ);
	const narrow = useNarrowViewport();
	const [composeMode, setComposeMode] = useState<ComposeMode | null>(null);
	const viewer = useMemo(() => ImageViewer.createHandle(), []);

	if (
		route.value.kind === "settings" &&
		focus &&
		(focus.kind === "workspace" || focus.kind === "thing")
	) {
		return <Settings target={focus} />;
	}

	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return (
				<div className={styles["fullState"]}>
					{hold.why ? <ErrorLine text={hold.why} /> : <NotAvailable />}
				</div>
			);
		case "failed":
			return (
				<div className={styles["fullState"]}>
					<ErrorLine text={hold.error} />
				</div>
			);
		case "ready":
			return (
				<Tooltip.Provider delay={300}>
					<FeedProvider
						apiHeld={hold.held}
						go={route.go}
						openCompose={setComposeMode}
						replace={route.replace}
						route={route.value}
						viewer={viewer}
					>
						<div className={styles["shell"]} data-narrow={narrow || undefined}>
							{narrow ? null : <DesktopNav />}
							<main className={styles["centerCol"]}>
								<FeedRouteContent go={route.go} route={route.value} />
							</main>
							{narrow ? null : <RightRail />}
							{narrow ? <PhoneBottomBar /> : null}
						</div>
						<ComposeSheet
							mode={composeMode}
							onClose={() => setComposeMode(null)}
						/>
						<FeedImageViewer viewer={viewer} />
					</FeedProvider>
				</Tooltip.Provider>
			);
	}
}
