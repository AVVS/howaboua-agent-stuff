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
const v2 = process.env.SHEPHERDR_TURN_PROTOCOL === "2";
const statePath = prefix + ".state.json";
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
const rawSession = agy ? input.conversationId : input.session_id;
const harnessSessionId = nonEmpty(rawSession) ? rawSession : undefined;

if (agy && event === "SessionStart") {
	if (harnessSessionId && /^[a-f0-9-]{36}$/.test(harnessSessionId))
		await writeAtomic(prefix + ".conversation", harnessSessionId, true);
	console.log("{}");
} else if (event === "Stop") await handleStop();
else await handleNoticeEvent();

async function handleStop() {
	const before = await readState();
	const reply = agy
		? await agyStopReply(input)
		: typeof input.last_assistant_message === "string"
			? input.last_assistant_message
			: null;
	const after = await readState();
	const ambiguous =
		before.raw !== after.raw ||
		(before.exists && !before.state) ||
		Boolean(
			before.state &&
			(before.state.state !== "working" ||
				before.state.harnessSessionId !== harnessSessionId),
		);
	const turnSeq = before.state ? before.state.turnSeq : 1;
	const consumedNoticeIds =
		!ambiguous && before.state ? before.state.consumed.map((c) => c.id) : [];

	if (v2) {
		const payload = {
			version: 2,
			turnSeq: ambiguous && !before.state ? 0 : turnSeq,
			consumedNoticeIds,
			reply,
			...(ambiguous ? { ambiguous: true } : {}),
			...(harnessSessionId ? { harnessSessionId } : {}),
		};
		await writeAtomic(
			prefix + ".stop-" + randomUUID() + ".json",
			JSON.stringify(payload),
		);
	} else {
		await writeAtomic(
			prefix + "." + randomUUID(),
			typeof reply === "string" ? reply : "",
		);
	}
	if (!ambiguous) await writeState("idle", turnSeq, []).catch(() => {});
	console.log("{}");
}

async function handleNoticeEvent() {
	const prev = (await readState()).state;
	const mismatch = Boolean(
		prev?.harnessSessionId !== undefined &&
		prev.harnessSessionId !== harnessSessionId,
	);
	const isNewTurn = agy
		? event === "PreInvocation" && input.invocationNum === 0
		: event === "UserPromptSubmit";
	const continueTurn = !mismatch && !isNewTurn && prev?.state === "working";
	const turnSeq = mismatch
		? 0
		: continueTurn
			? prev.turnSeq
			: (prev?.turnSeq ?? 0) + 1;
	const delivered = await drainNotices(turnSeq);
	if (!mismatch) {
		const consumed = new Map(
			(continueTurn ? prev.consumed : []).map((c) => [c.id, c]),
		);
		for (const item of delivered) {
			consumed.set(item.id, { id: item.id, consumedAt: item.consumedAt });
		}
		await writeState("working", turnSeq, [...consumed.values()]).catch(
			() => {},
		);
	}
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

async function drainNotices(turnSeq) {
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
		const consumedAt = new Date().toISOString();
		const receipt = { noticeId, consumedAt, hookEvent: event, turnSeq };
		let created;
		try {
			created = await writeAtomic(
				join(dir, base + ".receipt-" + noticeId + ".json"),
				JSON.stringify(receipt),
				true,
			);
		} catch {
			await restoreClaim(claimPath, srcPath);
			break;
		}
		if (!created) {
			await unlink(claimPath).catch(() => {});
			continue;
		}
		delivered.push({ id: noticeId, consumedAt, text, claimPath });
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

async function readState() {
	let rawText;
	try {
		rawText = await readFile(statePath, "utf8");
	} catch (error) {
		return {
			exists: error?.code !== "ENOENT",
			raw: undefined,
			state: undefined,
		};
	}
	const parsed = parseObject(rawText);
	return {
		exists: true,
		raw: rawText,
		state: validState(parsed) ? parsed : undefined,
	};
}

function validState(v) {
	return (
		Boolean(v) &&
		(v.state === "working" || v.state === "idle") &&
		nonNegInt(v.turnSeq) &&
		nonEmpty(v.updatedAt) &&
		Array.isArray(v.consumed) &&
		v.consumed.every(
			(c) => isObj(c) && nonEmpty(c.id) && nonEmpty(c.consumedAt),
		) &&
		(v.harnessSessionId === undefined || nonEmpty(v.harnessSessionId))
	);
}

async function writeState(state, turnSeq, consumed) {
	await writeAtomic(
		statePath,
		JSON.stringify({
			state,
			turnSeq,
			consumed,
			updatedAt: new Date().toISOString(),
			...(harnessSessionId ? { harnessSessionId } : {}),
		}),
	);
}

async function writeAtomic(filePath, content, once = false) {
	const tmp = filePath + "." + process.pid + "." + randomUUID() + ".tmp";
	try {
		await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
		if (!once) {
			await rename(tmp, filePath);
			return true;
		}
		await link(tmp, filePath);
		return true;
	} catch (error) {
		if (once && error?.code === "EEXIST") return false;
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
