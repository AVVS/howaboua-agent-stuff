import { reportError, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { author } from "../author.ts";
import { type Outcome, type Routine, Runner } from "../contract.ts";
import type { FeedBridgeService } from "../feed.ts";
import type { RoamContext } from "../plugin.ts";
import { failed } from "../tool-copy.ts";
import type { PendingFeed } from "./rows.ts";

const MAX_REPORTS = 3;

/** One run on the session's worker. A second failure in a row reaches the agent, so a broken routine is never just quiet. */
export function runRoutine(
	routine: Routine,
	slot: string,
	failures: number,
	runtime: ServerRuntime,
	ctx: RoamContext,
	savePending: (delivery: PendingFeed) => Promise<boolean>,
	getFeedBridge?: () => FeedBridgeService | undefined,
	pendingFeed?: PendingFeed,
): Promise<Outcome | "gone" | "superseded"> {
	return runtime.host.root(async (root) => {
		const { session, name } = routine;
		const things = await root.get(Things, {});
		const [state] = await things.archivedOf(
			// A session is a workspace with the same id.
			{ workspaces: [session as unknown as WorkspaceId] },
			root,
		);
		if (!state) return "gone";
		if (state.archived)
			return {
				ending: "quiet",
				text: "Skipped: the session is archived",
			};
		const request = pendingFeed?.request ?? `routine:${routine.id}:${slot}`;
		const outcome =
			pendingFeed?.outcome ?? (await attempt(routine, request, root));
		let result = outcome;
		const feedText =
			outcome.feedText ??
			(routine.feed && outcome.ending === "post" && outcome.postTo !== "chat"
				? outcome.text
				: undefined);
		if (feedText) {
			if (
				outcome.feedText &&
				!pendingFeed &&
				!(await savePending({ request, outcome }))
			)
				return "superseded";
			try {
				const bridge = getFeedBridge?.();
				if (!bridge && outcome.feedText) throw new Error("Feed is unavailable");
				if (bridge) {
					const slug =
						name
							.toLowerCase()
							.replace(/[^a-z0-9-]+/g, "-")
							.replace(/^-+|-+$/g, "")
							.slice(0, 24) || routine.id.slice(0, 24);
					await bridge.publish(
						{
							requestId: `${request}:feed`,
							authorKind: "routine",
							authorId: `routine:${routine.id}`,
							authorHandle: `routine-${slug}`,
							authorName: name,
							authorAbout: `Routine (${routine.schedule})`,
							sourceSession: session,
							workspace: session as unknown as WorkspaceId,
							text: feedText,
							links: [
								{
									kind: "session",
									label: name,
									session,
									workspace: session as unknown as WorkspaceId,
								},
							],
						},
						root,
					);
				}
			} catch (error) {
				root.abortSignal?.throwIfAborted();
				reportError(`routines: feed publish failed for ${name}`, error, root);
				// A routine-level mirror is optional. The original already reached chat.
				if (!outcome.feedText) return outcome;
				result = {
					ending: "failed",
					text: "Could not publish to Feed",
				};
			}
		}
		if (result.ending === "failed" && failures > 0) {
			try {
				const control = await root.get(SessionControl, { session });
				await control.send(
					{
						text: failed(name, result.text),
						author: author(name),
						requestId: `${request}:failed`,
						whenBusy: "followUp",
					},
					root,
				);
			} catch (error) {
				root.abortSignal?.throwIfAborted();
				reportError(`routines: failure notice failed for ${name}`, error, root);
			}
		}
		return result;
	}, ctx);
}

async function attempt(
	{ session, recent, ...routine }: Routine,
	request: string,
	root: RoamContext,
): Promise<Outcome> {
	const { conversation, inChat, memory, name, prompt, script, tool } = routine;
	try {
		const runner = await root.get(Runner, { session });
		return await runner.run(
			{
				name,
				script,
				memory,
				tool,
				conversation,
				prompt,
				inChat,
				reports: recent
					.filter(({ ending }) => ending === "post")
					.slice(0, MAX_REPORTS)
					.map(({ text }) => text),
				request,
			},
			root,
		);
	} catch (error) {
		root.abortSignal?.throwIfAborted();
		return {
			ending: "failed",
			text: error instanceof Error ? error.message : String(error),
		};
	}
}
