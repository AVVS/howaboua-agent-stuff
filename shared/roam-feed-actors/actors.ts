// Shared optional registry tokens for `howaboua.feed` external actors.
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
