import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	link,
	readFile,
	readdir,
	rename,
	unlink,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";

const NON_REPLY_REASONS = new Set([
	"ERROR",
	"USER_CANCELED",
	"MAX_INVOCATIONS",
	"MAX_FORCED_INVOCATIONS",
	"MAX_TOKEN_BUDGET_EXCEEDED",
	"TERMINAL_CUSTOM_HOOK",
]);
const prefix = process.env.SHEPHERDR_STOP_PREFIX;
if (!prefix) process.exit(0);

const agy = process.argv[2] === "agy";
const dir = dirname(prefix);
const base = basename(prefix);

let raw = "";
for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk;
const input = parseObject(raw);
const event = input && (agy ? input.hookEventName : input.hook_event_name);
const subagent =
	input &&
	(agy
		? input.rootConversationId &&
			input.rootConversationId !== input.conversationId
		: input.agent_id);
if (!nonEmpty(event) || subagent) {
	console.log("{}");
	process.exit(0);
}
const harnessSessionId =
	agy && nonEmpty(input.conversationId) ? input.conversationId : undefined;

if (agy && event === "SessionStart") {
	if (harnessSessionId && /^[a-f0-9-]{36}$/.test(harnessSessionId))
		await writeAtomic(prefix + ".conversation", harnessSessionId, true);
	console.log("{}");
} else if (event === "Stop") await handleStop();
else await handleNoticeEvent();

async function handleStop() {
	const reply = agy
		? await agyStopReply(input)
		: typeof input.last_assistant_message === "string"
			? input.last_assistant_message
			: null;
	await writeAtomic(
		prefix + "." + randomUUID(),
		typeof reply === "string" ? reply : "",
	);
	console.log("{}");
}

async function handleNoticeEvent() {
	const delivered = await drainNotices();
	for (const item of delivered) await unlink(item.claimPath).catch(() => {});
	const messages = delivered.map((item) => item.text);
	console.log(
		JSON.stringify(
			!messages.length
				? {}
				: agy
					? {
							injectSteps: messages.map((systemMessage) => ({
								systemMessage: { systemMessage },
							})),
						}
					: {
							hookSpecificOutput: {
								hookEventName: event,
								additionalContext: messages.join("\n\n"),
							},
						},
		),
	);
}

async function drainNotices() {
	const inbox = base + ".notice-";
	const names = (await readdir(dir))
		.filter((n) => n.startsWith(inbox) && !n.endsWith(".tmp"))
		.sort();
	const delivered = [];
	for (const name of names) {
		const noticeId = name.slice(inbox.length);
		if (!safeId(noticeId)) continue;
		const srcPath = join(dir, name);
		const claimPath = join(dir, base + ".claim-" + randomUUID() + ".tmp");
		try {
			await rename(srcPath, claimPath);
		} catch (error) {
			if (error?.code === "ENOENT") continue;
			throw error;
		}
		let text;
		try {
			text = await readFile(claimPath, "utf8");
		} catch {
			await restoreClaim(claimPath, srcPath);
			break;
		}
		delivered.push({ text, claimPath });
	}
	return delivered;
}

async function restoreClaim(claimPath, srcPath) {
	await link(claimPath, srcPath)
		.then(() => unlink(claimPath).catch(() => {}))
		.catch(() => {});
}

async function agyStopReply(payload) {
	if (
		typeof payload.terminationReason === "string" &&
		NON_REPLY_REASONS.has(payload.terminationReason)
	)
		return null;
	if (!nonEmpty(payload.transcriptPath)) return null;
	return finalReply(payload.transcriptPath).catch(() => null);
}

async function finalReply(transcriptPath) {
	let candidate;
	await forEachStep(transcriptPath, (step) => {
		if (step.type === "USER_INPUT" || step.type === "ERROR_MESSAGE")
			candidate = undefined;
		else if (step.type === "PLANNER_RESPONSE")
			candidate = isFinalPlanner(step) ? step : undefined;
	});
	if (!candidate) return null;
	if (!isTruncated(candidate) && typeof candidate.content === "string")
		return candidate.content;
	if (
		basename(transcriptPath) !== "transcript.jsonl" ||
		!nonNegInt(candidate.step_index)
	)
		return null;
	let matched;
	let count = 0;
	let superseded = false;
	await forEachStep(
		join(dirname(transcriptPath), "transcript_full.jsonl"),
		(step) => {
			if (step.step_index === candidate.step_index) {
				count += 1;
				matched = step;
			} else if (
				nonNegInt(step.step_index) &&
				step.step_index > candidate.step_index &&
				(step.type === "USER_INPUT" ||
					step.type === "ERROR_MESSAGE" ||
					step.type === "PLANNER_RESPONSE")
			)
				superseded = true;
		},
	);
	if (
		superseded ||
		count !== 1 ||
		!isFinalPlanner(matched) ||
		isTruncated(matched) ||
		typeof matched.content !== "string" ||
		(candidate.created_at !== undefined &&
			matched.created_at !== undefined &&
			candidate.created_at !== matched.created_at)
	)
		return null;
	return matched.content;
}

async function forEachStep(filePath, fn) {
	const lines = createInterface({
		input: createReadStream(filePath),
		crlfDelay: Infinity,
	});
	for await (const line of lines) {
		if (line.trim()) fn(JSON.parse(line));
	}
}

async function writeAtomic(filePath, content, once = false) {
	const tmp = filePath + "." + process.pid + "." + randomUUID() + ".tmp";
	try {
		await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
		if (!once) {
			await rename(tmp, filePath);
			return;
		}
		await link(tmp, filePath);
	} catch (error) {
		if (once && error?.code === "EEXIST") return;
		throw error;
	} finally {
		await unlink(tmp).catch(() => {});
	}
}

function parseObject(text) {
	try {
		const v = JSON.parse(text);
		return isObj(v) ? v : undefined;
	} catch {
		return undefined;
	}
}

function isFinalPlanner(s) {
	return (
		isObj(s) &&
		s.type === "PLANNER_RESPONSE" &&
		s.source === "MODEL" &&
		s.status === "DONE" &&
		!(Array.isArray(s.tool_calls) && s.tool_calls.length > 0)
	);
}

function isTruncated(s) {
	return s.truncated_fields === undefined
		? false
		: !Array.isArray(s.truncated_fields) ||
				s.truncated_fields.includes("content");
}

function safeId(v) {
	return v.length > 0 && v !== "." && v !== ".." && !/[/\\\0]/.test(v);
}

function isObj(v) {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
function nonEmpty(v) {
	return typeof v === "string" && v.length > 0;
}
function nonNegInt(v) {
	return typeof v === "number" && Number.isInteger(v) && v >= 0;
}
