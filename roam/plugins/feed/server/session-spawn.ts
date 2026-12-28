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
import type { RoamContext } from "../plugin.ts";
import {
	canPersonMakeSession,
	canPersonWriteSession,
	workspaceMeta,
} from "./access.ts";
import { excerpt } from "./parse.ts";

function formatSeed(
	post: Post,
	parents: readonly Post[],
	replies: readonly Post[],
	prompt?: string,
): string {
	const lines: string[] = [];
	if (prompt?.trim()) {
		lines.push(prompt.trim());
		lines.push("");
		lines.push("---");
		lines.push("");
	}
	lines.push("Started from a Roam Feed post.");
	lines.push("");
	if (parents.length > 0) {
		lines.push("## Parent Thread");
		for (const p of parents) {
			lines.push(
				`- **${p.author.name}** (@${p.author.handle}): ${p.deleted ? "[deleted]" : p.text}`,
			);
		}
		lines.push("");
	}
	lines.push(`## Post by ${post.author.name} (@${post.author.handle})`);
	lines.push(post.deleted ? "[deleted]" : post.text);
	if (post.links.length > 0) {
		lines.push("");
		lines.push("Links:");
		for (const link of post.links) {
			if (link.preview) {
				const p = link.preview;
				const who = p.authorName
					? ` by ${p.authorName}${p.authorHandle ? ` (@${p.authorHandle})` : ""}`
					: "";
				const heading = p.title || p.site || link.label;
				lines.push(`- ${heading}${who} (${p.url})`);
				if (p.text) lines.push(`  > ${p.text.replaceAll("\n", "\n  > ")}`);
				if (p.quote?.text) {
					lines.push(
						`  > Quoting ${p.quote.authorName}${p.quote.authorHandle ? ` (@${p.quote.authorHandle})` : ""}: ${p.quote.text}`,
					);
				}
			} else {
				lines.push(`- ${link.label}${link.url ? ` (${link.url})` : ""}`);
			}
		}
	}
	if (replies.length > 0) {
		lines.push("");
		lines.push("## Replies");
		for (const r of replies.slice(0, 20)) {
			lines.push(
				`- **${r.author.name}** (@${r.author.handle}): ${r.deleted ? "[deleted]" : r.text}`,
			);
		}
	}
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
	const text = formatSeed(args.post, args.parents, args.replies, args.prompt);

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
				text,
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
			text,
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
