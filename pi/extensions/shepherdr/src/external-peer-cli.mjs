import { lstat, readFile } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { requestContext } from "./remote/shepherdr-context.mjs";

const PROTOCOL = 1;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class CliError extends Error {
	/** @param {string} message @param {number} [exitCode] */
	constructor(message, exitCode = 1) {
		super(message);
		this.exitCode = exitCode;
	}
}

/** @param {string} path @param {string} label */
async function checkPrivateFile(path, label) {
	let info;
	try {
		info = await lstat(path);
	} catch (error) {
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			error.code === "ENOENT"
		)
			throw new CliError(`${label} not found`);
		throw error;
	}
	if (!info.isFile()) throw new CliError(`${label} is not a regular file`);
	if (typeof process.getuid === "function" && info.uid !== process.getuid())
		throw new CliError(`${label} is owned by another user`);
	if ((info.mode & 0o077) !== 0)
		throw new CliError(`${label} permissions must be 0600`);
}

async function readDescriptor() {
	const prefix = process.env.SHEPHERDR_STOP_PREFIX;
	if (typeof prefix !== "string" || !isAbsolute(prefix))
		throw new CliError("SHEPHERDR_STOP_PREFIX is missing or invalid");
	const peerPath = `${prefix}.peer.json`;
	await checkPrivateFile(peerPath, "Peer descriptor");
	const raw = JSON.parse(await readFile(peerPath, "utf8"));
	if (!raw || typeof raw !== "object" || Array.isArray(raw))
		throw new CliError("Peer descriptor is invalid");
	const { protocol, contextPath, stopId } = raw;
	if (
		protocol !== PROTOCOL ||
		typeof stopId !== "string" ||
		!UUID_RE.test(stopId) ||
		basename(prefix) !== stopId ||
		typeof contextPath !== "string" ||
		!isAbsolute(contextPath) ||
		!contextPath.endsWith(".shepherdr-context.json")
	)
		throw new CliError("Peer descriptor fields failed validation");
	await checkPrivateFile(contextPath, "Parent context receiver");
	return { contextPath, stopId };
}

async function readStdinBounded() {
	let total = 0;
	/** @type {Buffer[]} */
	const chunks = [];
	for await (const chunk of process.stdin) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		total += buf.length;
		if (total > MAX_MESSAGE_BYTES)
			throw new CliError("Message exceeds size limit", 2);
		chunks.push(buf);
	}
	return Buffer.concat(chunks, total).toString("utf8");
}

/** @param {string[]} argv */
function parseArgs(argv) {
	const usage =
		"Usage: external-peer-cli.mjs peers | send --target <target> (--message <text> | --stdin) | complete --task <uuid> --status <done|blocked> (--message <text> | --stdin)";
	if (argv[0] === "--help" || argv[0] === "-h") throw new CliError(usage, 0);
	if (argv[0] === "peers") {
		if (argv.length !== 1) throw new CliError(usage, 2);
		return { command: /** @type {const} */ ("peers") };
	}
	if (argv[0] === "complete") {
		/** @type {string | undefined} */
		let task;
		/** @type {string | undefined} */
		let status;
		/** @type {string | undefined} */
		let message;
		let stdin = false;
		for (let i = 1; i < argv.length; i += 1) {
			const arg = argv[i];
			if (arg === "--task" && task === undefined && argv[i + 1]) {
				task = argv[++i];
			} else if (arg === "--status" && status === undefined && argv[i + 1]) {
				status = argv[++i];
			} else if (
				arg === "--message" &&
				message === undefined &&
				argv[i + 1] !== undefined
			) {
				message = argv[++i];
			} else if (arg === "--stdin" && !stdin) {
				stdin = true;
			} else {
				throw new CliError(usage, 2);
			}
		}
		if (
			!task ||
			!UUID_RE.test(task) ||
			(status !== "done" && status !== "blocked") ||
			(message !== undefined) === stdin
		)
			throw new CliError(usage, 2);
		return {
			command: /** @type {const} */ ("complete"),
			task,
			status,
			message,
			stdin,
		};
	}
	if (argv[0] !== "send") throw new CliError(usage, 2);
	/** @type {string | undefined} */
	let target;
	/** @type {string | undefined} */
	let message;
	let stdin = false;
	for (let i = 1; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--target" && target === undefined && argv[i + 1]) {
			target = argv[++i];
		} else if (
			arg === "--message" &&
			message === undefined &&
			argv[i + 1] !== undefined
		) {
			message = argv[++i];
		} else if (arg === "--stdin" && !stdin) {
			stdin = true;
		} else {
			throw new CliError(usage, 2);
		}
	}
	if (!target || (message !== undefined) === stdin)
		throw new CliError(usage, 2);
	return { command: /** @type {const} */ ("send"), target, message, stdin };
}

async function main() {
	if (process.argv[2] === "--agy-mcp") {
		const { serve } = await import("./external-peer-mcp.mjs");
		const prefix = process.env.SHEPHERDR_STOP_PREFIX;
		if (!prefix || !isAbsolute(prefix)) return serve();
		let conversation;
		return serve(async (args, message, meta) => {
			const id = meta?.["antigravity.google/conversation_id"];
			const root = meta?.["antigravity.google/root_conversation_id"];
			if (
				typeof id !== "string" ||
				!UUID_RE.test(id) ||
				(root && id !== root) ||
				meta?.["antigravity.google/parent_conversation_id"]
			)
				throw new CliError("Missing or nested Antigravity conversation");
			// A shared server must never route another conversation through its launch identity.
			if (!conversation) {
				const path = prefix + ".conversation";
				await checkPrivateFile(path, "Antigravity worker binding");
				conversation = await readFile(path, "utf8");
			}
			if (conversation !== id)
				throw new CliError(
					"Antigravity conversation does not match this worker",
				);
			return invoke(args, message);
		});
	}
	if (process.argv[2] === "--mcp") {
		const { serve } = await import("./external-peer-mcp.mjs");
		return serve((args, message) => invoke(args, message));
	}
	const args = parseArgs(process.argv.slice(2));
	const message =
		args.command === "send" || args.command === "complete"
			? args.stdin
				? await readStdinBounded()
				: /** @type {string} */ (args.message)
			: undefined;
	const result = await invoke(args, message);
	if (!result.ok) process.exitCode = 1;
	(result.ok ? process.stdout : process.stderr).write(
		`${JSON.stringify(result)}\n`,
	);
}

async function invoke(args, message) {
	if (message !== undefined) {
		if (Buffer.byteLength(message) > MAX_MESSAGE_BYTES)
			throw new CliError("Message exceeds size limit", 2);
		if (!message.trim()) throw new CliError("Message must not be empty", 2);
		if (args.command === "send" && message.trimStart().startsWith("/"))
			throw new CliError("Leading / commands are not permitted", 2);
	}
	const { contextPath, stopId } = await readDescriptor();
	const request =
		args.command === "peers"
			? { operation: "external-peers", stopId }
			: args.command === "complete"
				? {
						operation: "external-complete",
						stopId,
						taskId: args.task,
						status: args.status,
						message,
					}
				: { operation: "external-send", stopId, target: args.target, message };
	let result;
	try {
		result = await requestContext(
			contextPath,
			request,
			AbortSignal.timeout(10_000),
		);
	} catch (error) {
		const messageText = error instanceof Error ? error.message : String(error);
		if (
			(args.command === "send" || args.command === "complete") &&
			/^Shared context response lost\b/.test(messageText)
		) {
			return {
				ok: false,
				delivery: "unconfirmed",
				error:
					args.command === "complete"
						? "Response lost after completion request; completion may have been recorded. Do not retry blindly."
						: "Response lost after send; delivery may have completed. Do not retry blindly.",
			};
		}
		throw error;
	}
	if (
		!result ||
		typeof result !== "object" ||
		Array.isArray(result) ||
		!("ok" in result) ||
		result.ok !== true
	)
		throw new CliError("Parent returned an invalid peer response");
	if (
		args.command === "peers" &&
		(!("peers" in result) || !Array.isArray(result.peers))
	)
		throw new CliError("Parent returned an invalid peers list");
	if (
		args.command === "send" &&
		(!("kind" in result) ||
			typeof result.kind !== "string" ||
			!("status" in result) ||
			typeof result.status !== "string")
	)
		throw new CliError("Parent returned an invalid send receipt");
	if (
		args.command === "complete" &&
		(!("taskId" in result) ||
			result.taskId !== args.task ||
			!("status" in result) ||
			result.status !== args.status)
	)
		throw new CliError("Parent returned an invalid completion receipt");
	return result;
}

main().catch((error) => {
	if (error instanceof CliError && error.exitCode === 0) {
		process.stdout.write(`${error.message}\n`);
		return;
	}
	const exitCode = error instanceof CliError ? error.exitCode : 1;
	process.stderr.write(
		`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`,
	);
	process.exitCode = exitCode;
});
