import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	ForumIcon,
	thingPage,
	workspaceView,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { FeedKind } from "./contract.ts";
import { messages } from "./messages.ts";
import {
	FeedApp,
	feedPlugin,
	FeedThingView,
	FeedWorkspaceView,
} from "./plugin.ts";
import { FeedActorFace, FeedCardRenderer } from "./registries.ts";
import {
	FeedHomeTile,
	FeedRailButton,
	FeedSettings,
	ProjectFeedView,
} from "./ui/roam-entries.tsx";
import { feedRoute, SETTINGS_ROUTE } from "./ui/route.ts";
import { CodingHostedFeedView, FeedAppView } from "./ui/shell.tsx";

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);

	host.serve(FeedCardRenderer, {
		compose: (table) => table.find(({ value }) => value)?.value,
	});
	host.serve(FeedActorFace, {
		compose: (table) => table.flatMap(({ value }) => (value ? [value] : [])),
	});

	appView(self, {
		id: FeedApp,
		title: messages.message("title"),
		icon: ForumIcon,
		component: FeedAppView,
		route: feedRoute,
		settingsPiece: SETTINGS_ROUTE,
	});

	homePart(self, {
		slot: "tile",
		part: feedPlugin.id("home-tile"),
		component: FeedHomeTile,
	});

	self.contribute(CodingRailSections, [
		{
			slot: "header",
			part: feedPlugin.id("rail-button"),
			order: 3,
			component: FeedRailButton,
		},
	]);

	workspaceView(self, {
		id: FeedWorkspaceView,
		title: messages.message("workspaceTab"),
		component: ProjectFeedView,
	});

	thingPage(self, FeedKind, {
		title: messages.message("title"),
		icon: ForumIcon,
		views: [
			{
				id: FeedThingView,
				title: messages.message("title"),
				area: "main",
				component: CodingHostedFeedView,
				route: feedRoute,
				read: [],
			},
		],
		configuration: true,
		settings: { component: FeedSettings },
	});
});
