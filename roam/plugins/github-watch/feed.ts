// Optional cross-plugin registry token for `howaboua.feed`.
// Zero hard dependencies: copied verbatim from `howaboua.feed` so GitHub Watch works without Feed.
import {
	type Context,
	type EpochMs,
	type PersonId,
	plugin,
	type SessionId,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";

const feed = plugin("howaboua.feed");

type LinkAttachment = {
	readonly kind: "session" | "workspace" | "document" | "url";
	readonly label: string;
	readonly workspace?: WorkspaceId;
	readonly session?: SessionId;
	readonly entry?: number;
	readonly thing?: ThingId;
	readonly url?: string;
};

type ExternalPublishInput = {
	readonly requestId: string;
	readonly authorKind: "routine" | "github" | "bot" | "guest" | "session";
	readonly authorId: string;
	readonly authorHandle?: string;
	readonly authorName: string;
	readonly authorAbout?: string;
	readonly authorFace?: string;
	readonly sourceSession?: SessionId | null;
	readonly sourceEntry?: number | null;
	readonly workspace?: WorkspaceId | null;
	readonly text: string;
	readonly replyTo?: string | null;
	readonly quoteOf?: string | null;
	readonly media?: readonly unknown[];
	readonly card?: { readonly code: string; readonly title?: string } | null;
	readonly poll?: {
		readonly question?: string;
		readonly options: readonly {
			readonly id: string;
			readonly label: string;
		}[];
		readonly multi?: boolean;
	} | null;
	readonly links?: readonly LinkAttachment[];
};

type GuestFeedCall = {
	readonly person: PersonId;
	readonly action:
		| "read"
		| "thread"
		| "search"
		| "post"
		| "reply"
		| "quote"
		| "repost"
		| "react"
		| "follow"
		| "actors"
		| "notifications"
		| "votePoll";
	readonly args: Record<string, unknown>;
};

type FeedDigest = {
	readonly sinceMs: number;
	readonly latestAt: EpochMs;
	readonly unreadMentions: number;
	readonly posts: readonly unknown[];
};

export type FeedBridgeService = {
	publish(input: ExternalPublishInput, ctx: Context): Promise<{ id: string }>;
	asGuest(input: GuestFeedCall, ctx: Context): Promise<unknown>;
	digest(actorId: string, sinceMs: number, ctx: Context): Promise<FeedDigest>;
};

export const FeedBridge = feed.registry<
	FeedBridgeService | undefined,
	FeedBridgeService | undefined
>("bridge", { version: 1 });
