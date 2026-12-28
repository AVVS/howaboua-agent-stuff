// Shared optional cross-plugin registry tokens for `howaboua.feed`.
// Actor/bridge/face registries live in `shared/roam-feed-actors/actors.ts` (Layer 1, zero hard deps).
import { plugin } from "@earendil-works/pi-roam/v1";

export {
	type ExternalActor,
	type ExternalPublishInput,
	FeedActorFace,
	type FeedActorFaceProps,
	type FeedActorFaceProvider,
	type FeedActorProvider,
	FeedActors,
	FeedBridge,
	type FeedBridgeService,
	type FeedCardAttachment,
	type FeedDigest,
	type FeedDigestPost,
	type FeedLinkAttachment,
	type FeedMediaRef,
	type FeedPollSpec,
	type FeedWakeEvent,
	type FeedWakeOutcome,
	type GuestFeedCall,
} from "./shared/roam-feed-actors/actors.ts";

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
