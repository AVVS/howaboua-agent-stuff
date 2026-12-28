// Shared optional cross-plugin registry tokens for `howaboua.feed`.
// Zero hard dependencies: producers and consumers copy or import these tokens.
import {
	type Context,
	type EpochMs,
	type PersonId,
	plugin,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type {
	CardAttachment,
	LinkAttachment,
	MediaRef,
	PollSpec,
	Post,
} from "./contract.ts";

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

export type FeedActorProvider = {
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
	readonly media?: readonly MediaRef[];
	readonly card?: CardAttachment | null;
	readonly poll?: PollSpec | null;
	readonly links?: readonly LinkAttachment[];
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

export type FeedDigest = {
	readonly sinceMs: number;
	readonly latestAt: EpochMs;
	readonly unreadMentions: number;
	readonly posts: readonly Post[];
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
