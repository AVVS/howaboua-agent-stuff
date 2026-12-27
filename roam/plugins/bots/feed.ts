// Shared optional registry tokens for `howaboua.feed`, so bots work without Feed.
import { type Context, type EpochMs, plugin } from "@earendil-works/pi-roam/v1";

export { FeedActors } from "./shared/roam-feed-actors/actors.ts";

const feed = plugin("howaboua.feed");

type FeedDigestPost = {
	readonly id: string;
	readonly createdAt: EpochMs;
	readonly author: {
		readonly id: string;
		readonly handle: string;
		readonly name: string;
	};
	readonly text: string;
	readonly replyTo: string | null;
	readonly quoteOf: string | null;
};

type FeedDigest = {
	readonly sinceMs: number;
	readonly latestAt: EpochMs;
	readonly unreadMentions: number;
	readonly posts: readonly FeedDigestPost[];
};

export type FeedBridgeService = {
	publish(
		input: Record<string, unknown>,
		ctx: Context,
	): Promise<{ id: string }>;
	asGuest(input: Record<string, unknown>, ctx: Context): Promise<unknown>;
	digest(actorId: string, sinceMs: number, ctx: Context): Promise<FeedDigest>;
};

export const FeedBridge = feed.registry<
	FeedBridgeService | undefined,
	FeedBridgeService | undefined
>("bridge", { version: 1 });

type FeedActorFaceProps = {
	readonly actorId: string;
	readonly face: string;
	readonly name: string;
	readonly size: number;
	readonly busy?: boolean;
};

type FeedActorFaceProvider = {
	readonly kind: "bot" | "guest";
	render(props: FeedActorFaceProps): unknown;
};

export const FeedActorFace = feed.registry<
	FeedActorFaceProvider | undefined,
	readonly FeedActorFaceProvider[]
>("actor-face", { version: 1 });
