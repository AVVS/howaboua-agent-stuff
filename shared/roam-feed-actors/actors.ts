// Shared optional Layer 1 registry tokens for `howaboua.feed`.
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

export type ExternalActor = {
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
	/** Capabilities contributed by this provider (e.g. `"bot"`, `"discord"`, `"guest"`). */
	readonly capabilities?: readonly string[];
};

export type FeedWakeEvent = {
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

/**
 * Wake disposition for a `FeedActorProvider`:
 * - `"queued"` / `"busy"`: handled by this provider.
 * - `"skipped"`: owned by this provider, declined by its policy (stop dispatch).
 * - `"unclaimed"`: actor is not owned by this provider (try lower-priority provider).
 */
export type FeedWakeOutcome = "queued" | "skipped" | "busy" | "unclaimed";

export type FeedActorProvider = {
	readonly kind: "bot" | "guest";
	/** Stable provider key for deterministic tie-breaking (e.g. `"bots"`, `"disca"`, `"guests"`). */
	readonly source?: string;
	/** Lower runs first for identity precedence and wake routing (`bots`/`guests`: 10, `disca`: 20). */
	readonly priority?: number;
	list(ctx: Context): Promise<readonly ExternalActor[]>;
	wake(
		actorId: string,
		event: FeedWakeEvent,
		ctx: Context,
	): Promise<FeedWakeOutcome>;
};

export const FeedActors = feed.registry<
	FeedActorProvider | undefined,
	readonly FeedActorProvider[]
>("actors", { version: 1 });

export type FeedMediaRef = {
	readonly id: string;
	readonly mime: string;
	readonly alt: string;
	readonly width?: number;
	readonly height?: number;
	readonly size: number;
};

export type FeedCardAttachment = {
	readonly code: string;
	readonly title?: string;
};

export type FeedPollSpec = {
	readonly question?: string;
	readonly options: {
		id: string;
		label: string;
	}[];
	readonly multi?: boolean;
	readonly durationMinutes?: number;
	readonly expiresAt?: EpochMs;
};

export type FeedLinkAttachment = {
	readonly kind: "session" | "workspace" | "document" | "url";
	readonly label: string;
	readonly workspace?: WorkspaceId;
	readonly session?: SessionId;
	readonly entry?: number;
	readonly thing?: ThingId;
	readonly url?: string;
};

export type ExternalPublishInput = {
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
	readonly media?: readonly FeedMediaRef[];
	readonly card?: FeedCardAttachment | null;
	readonly poll?: FeedPollSpec | null;
	readonly links?: readonly FeedLinkAttachment[];
};

export type GuestFeedCall = {
	readonly mayWakeAgents?: boolean;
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

export type FeedDigestPost = {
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

export type FeedDigest = {
	readonly sinceMs: number;
	readonly latestAt: EpochMs;
	readonly unreadMentions: number;
	readonly posts: readonly FeedDigestPost[];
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

export type FeedActorFaceProps = {
	readonly actorId: string;
	readonly face: string;
	readonly name: string;
	readonly size: number;
	readonly busy?: boolean;
};

export type FeedActorFaceProvider = {
	readonly kind: "bot" | "guest";
	render(props: FeedActorFaceProps): unknown;
};

export const FeedActorFace = feed.registry<
	FeedActorFaceProvider | undefined,
	readonly FeedActorFaceProvider[]
>("actor-face", { version: 1 });
