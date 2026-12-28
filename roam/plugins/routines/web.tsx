import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CalendarMonthIcon,
	plugin,
	requestForm,
	thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import {
	entryRenderer,
	SessionParts,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { RoutinesKind, Suggestion } from "./contract.ts";
import { messages } from "./messages.ts";
import { RoutinesPageView } from "./page.tsx";
import { Post } from "./pane/post.tsx";
import { RoutinesPane } from "./pane/pane.tsx";
import {
	SuggestionDescription,
	SuggestionForm,
} from "./pane/suggestion-form.tsx";
import { RoutinePost, routinesPlugin } from "./plugin.ts";
import { routinesSection } from "./rail.tsx";
import { RoutinesMake, RoutinesSettings } from "./settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(CodingRailSections, [routinesSection]);
	entryRenderer(self, RoutinePost, ({ entry }) => <Post {...entry.data} />);
	self.contribute(SessionParts, [
		sidePart({
			token: plugin(routinesPlugin.name).sidePart<undefined>("pane"),
			title: messages.message("title"),
			icon: CalendarMonthIcon,
			component: RoutinesPane,
		}),
	]);
	requestForm(self, Suggestion, SuggestionForm, {
		title: messages.message("suggestion"),
		icon: CalendarMonthIcon,
		description: SuggestionDescription,
	});
	// switchesPage registers no views. Keep the same seeded tools thing for Settings and navigation.
	thingPage(self, RoutinesKind, {
		title: messages.message("title"),
		icon: CalendarMonthIcon,
		configuration: true,
		hiddenLine: messages.message("toolsHidden"),
		make: { component: RoutinesMake },
		settings: { component: RoutinesSettings },
		views: [
			{
				id: routinesPlugin.view("overview"),
				title: messages.message("title"),
				area: "main",
				component: RoutinesPageView,
			},
		],
	});
});
