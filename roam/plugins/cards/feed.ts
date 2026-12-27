// Optional cross-plugin registry tokens for `howaboua.feed`.
// Zero hard dependencies: copied verbatim from `howaboua.feed` so Cards works without Feed.
import { plugin } from "@earendil-works/pi-roam/v1";

const feed = plugin("howaboua.feed");

export type FeedCardValidatorService = {
	validate(code: string): string[];
};

export const FeedCardValidator = feed.registry<
	FeedCardValidatorService | undefined,
	FeedCardValidatorService | undefined
>("card-validator", { version: 1 });

export type FeedCardRendererProps = {
	readonly id: string;
	readonly code: string;
	readonly title?: string;
	readonly onSay: (text: string) => void;
	readonly onFailed?: (reason: string) => void;
};

export type FeedCardRendererService = {
	render(props: FeedCardRendererProps): unknown;
};

export const FeedCardRenderer = feed.registry<
	FeedCardRendererService | undefined,
	FeedCardRendererService | undefined
>("card-renderer", { version: 1 });
