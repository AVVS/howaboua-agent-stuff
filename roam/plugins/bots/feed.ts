// Shared optional registry tokens for `howaboua.feed`, so bots work without Feed.
import {
	type Context,
	type EpochMs,
	type PersonId,
	plugin,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";

const feed = plugin("howaboua.feed");

type ExternalActor = {
	readonly id: string;
	readonly kind: "bot" | "guest";
	readonly handle: string;
	readonly name: string;
	readonly about: string;
	readonly face: string;
	readonly session?: SessionId;
	readonly person?: PersonId;
	readonly workspace?: WorkspaceId;
	readonly busy?: boolean;
	readonly activeJob?: string;
	readonly connected?: boolean;
	readonly acceptsAuto?: boolean;
};

type FeedWakeEvent = {
	readonly reason: "mention" | "reply" | "quote";
	readonly postId: string;
	readonly rootId: string;
	readonly authorId: string;
	readonly authorName: string;
	readonly authorHandle: string;
	readonly authorKind:
		| "person"
		| "bot"
		| "guest"
		| "session"
		| "routine"
		| "github";
	readonly excerpt: string;
	readonly workspace: WorkspaceId | null;
	readonly depth: number;
	readonly createdAt: EpochMs;
};

type FeedActorProvider = {
	readonly kind: "bot" | "guest";
	list(ctx: Context): Promise<readonly ExternalActor[]>;
	wake(
		actorId: string,
		event: FeedWakeEvent,
		ctx: Context,
	): Promise<"queued" | "skipped" | "busy">;
};

export const FeedActors = feed.registry<
	FeedActorProvider | undefined,
	readonly FeedActorProvider[]
>("actors", { version: 1 });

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
