// A skill as a folder of files, as every other agent reads one.
import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { stringify } from "yaml";
import type { SkillContent } from "./kind.ts";
import { skillName } from "./name.ts";

const quoted = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";

/** SKILL.md needs a description and an ASCII name. Without a description the title has to do. */
export function skillMarkdown(title: string, content: SkillContent) {
	const { description, markdown } = content;
	return (
		"---\n" +
		stringify({ name: skillName(title), description: description || title }) +
		"---\n\n" +
		markdown.trim() +
		"\n"
	);
}

/** Writes a skill to `directory`. SKILL.md comes last, so a folder that has one is whole. */
export async function writeSkillFolder(
	env: ExecutionEnv,
	directory: string,
	title: string,
	content: SkillContent,
	context: Context,
) {
	const files = [
		...content.files,
		{ path: "SKILL.md", content: skillMarkdown(title, content) },
	];
	for (const { path, content: text } of files) {
		const parts = [directory, ...path.split("/")];
		const [folder, target] = await Promise.all([
			env.joinPath(parts.slice(0, -1), context),
			env.joinPath(parts, context),
		]);
		if (!folder.ok) throw folder.error;
		if (!target.ok) throw target.error;
		const made = await env.createDir(
			folder.value,
			{ recursive: true },
			context,
		);
		if (!made.ok) throw made.error;
		const written = await env.writeFile(target.value, text, context);
		if (!written.ok) throw written.error;
		// Windows has no such bit, and an interpreter runs the script without it.
		if (text.startsWith("#!"))
			await env.exec(
				"chmod +x " + quoted(target.value),
				{ timeout: 5_000 },
				context,
			);
	}
}

/** The skill's folder on the agent's machine, one per state it was in. */
export async function placeSkill(
	env: ExecutionEnv,
	home: string,
	title: string,
	content: SkillContent,
	context: Context,
) {
	const state = createHash("sha256")
		.update(JSON.stringify([title, content]))
		.digest("hex")
		.slice(0, 12);
	const directory = await env.joinPath(
		[home, ".cache", "roam-skills", skillName(title) + "-" + state],
		context,
	);
	if (!directory.ok) throw directory.error;
	const whole = await env.joinPath([directory.value, "SKILL.md"], context);
	if (!whole.ok) throw whole.error;
	const there = await env.exists(whole.value, context);
	if (!there.ok) throw there.error;
	if (!there.value)
		await writeSkillFolder(env, directory.value, title, content, context);
	return directory.value;
}
