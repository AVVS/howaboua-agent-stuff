// Spawns a new Roam session seeded with a feed post and its thread context.
import {
	invalid,
	type PersonId,
	PI_WORKSPACE,
	type SessionId,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	makeWorkspace,
	type ServerRuntime,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	SessionControl,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import type { Post } from "../contract.ts";
import { formatPostContent } from "../format-post.ts";
import type { RoamContext } from "../plugin.ts";
import {
	AccessChecker,
	canPersonMakeSession,
	canPersonWriteSession,
	workspaceMeta,
} from "./access.ts";
import { excerpt } from "./parse.ts";

async function formatSeed(
	recipient: AccessChecker,
	post: Post,
	parents: readonly Post[],
	replies: readonly Post[],
	prompt?: string,
): Promise<string> {
	const lines: string[] = [];
	if (prompt?.trim()) {
		lines.push(prompt.trim());
		lines.push("");
		lines.push("---");
		lines.push("");
	}
	lines.push("Started from a Roam Feed post.");
	// Only the selected post is explicitly shared. Automatic context needs recipient access.
	const appendContext = async (heading: string, posts: readonly Post[]) => {
		const visible: string[] = [];
		for (const p of posts) {
			if (!(await recipient.canReadWorkspace(p.workspace))) continue;
			visible.push(
				`- **${p.author.name}** (@${p.author.handle}): ${p.deleted ? "[deleted]" : p.text}`,
			);
		}
		if (visible.length) lines.push("", heading, ...visible);
	};
	await appendContext("## Parent Thread", parents);
	lines.push("");
	lines.push(
		`## Post [${post.id}] by ${post.author.name} (@${post.author.handle})`,
	);
	const { quotedPost, repostedPost } = post;
	const visibleRepost =
		repostedPost && (await recipient.canReadWorkspace(repostedPost.workspace))
			? repostedPost
			: null;
	lines.push(
		formatPostContent({
			...post,
			quotedPost:
				(!post.repostOf || visibleRepost) &&
				quotedPost &&
				(await recipient.canReadWorkspace(quotedPost.workspace))
					? quotedPost
					: null,
			repostedPost: visibleRepost,
		}),
	);
	await appendContext("## Replies", replies.slice(0, 20));
	return lines.join("\n");
}

export async function spawnSessionFromPost(
	args: {
		person: PersonId;
		personName: string;
		post: Post;
		parents: readonly Post[];
		replies: readonly Post[];
		workspace?: WorkspaceId;
		targetSession?: SessionId;
		prompt?: string;
	},
	runtime: ServerRuntime,
	ctx: RoamContext,
): Promise<{ session: SessionId }> {
	const seedFor = (session: SessionId) =>
		formatSeed(
			new AccessChecker({ kind: "session", session }, runtime, ctx),
			args.post,
			args.parents,
			args.replies,
			args.prompt,
		);

	if (args.targetSession) {
		const allowed = await canPersonWriteSession(
			args.person,
			args.targetSession,
			runtime,
			ctx,
		);
		if (!allowed) {
			throw invalid("args", "You do not have permission to write to this chat");
		}
		const control = await ctx
			.get(SessionControl, { session: args.targetSession })
			.catch((error: unknown) => {
				throw invalid("args", `Could not reach chat: ${String(error)}`);
			});
		await control.send(
			{
				text: await seedFor(args.targetSession),
				author: {
					kind: "person",
					person: args.person,
					name: args.personName,
				},
				requestId: uuidv7(),
				whenBusy: "followUp",
			},
			ctx,
		);
		return { session: args.targetSession };
	}

	let targetWorkspace = args.workspace ?? args.post.workspace ?? PI_WORKSPACE;
	const info = await workspaceMeta(targetWorkspace, runtime, ctx);
	if (info?.kind === SessionWorkspace.name) {
		targetWorkspace = info.parent ?? PI_WORKSPACE;
	}
	if (
		!(await canPersonMakeSession(args.person, targetWorkspace, runtime, ctx))
	) {
		throw invalid(
			"args",
			"You do not have permission to start a session in this workspace",
		);
	}

	const rawName =
		args.prompt?.trim() || args.post.text || `Feed: ${args.post.author.name}`;
	const name = excerpt(rawName, 60) || "Feed discussion";

	const created = await runtime.host.root(async (root) => {
		const things = await root.get(Things, {});
		return makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: targetWorkspace,
				name,
				input: {},
				by: { kind: "person", person: args.person },
			},
			root,
		);
	}, ctx);

	const session = created.workspace as unknown as SessionId;
	const control = await ctx
		.get(SessionControl, { session })
		.catch((error: unknown) => {
			throw invalid(
				"args",
				`Session created but could not open: ${String(error)}`,
			);
		});
	await control.send(
		{
			text: await seedFor(session),
			author: {
				kind: "person",
				person: args.person,
				name: args.personName,
			},
			requestId: uuidv7(),
		},
		ctx,
	);
	return { session };
}
