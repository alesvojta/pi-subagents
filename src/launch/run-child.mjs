import { readFileSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync, spawn } from "node:child_process";

// One-shot child launcher. Rex starts it as the first process of the child's
// block, from the exact argv the parent passed (runtime, this file, capsule).
// It reads the launch capsule written by the parent pi process, deletes it,
// checks the block's Rex identity against the parent's block, and spawns the
// child with the merged environment:
//
//   child env = parent snapshot -> block identity -> controlled overrides
//
// Env data crosses this boundary as JSON, never as shell source, so values and
// names with shell-hostile characters cannot become code. This file must stay
// plain JavaScript with no package imports: it runs under whatever runtime the
// parent used.

const capsulePath = process.argv[2];
if (!capsulePath) {
	process.stderr.write("run-child: missing capsule path\n");
	process.exit(2);
}

let capsuleSource;
try {
	// One-shot even on malformed input: consume the file before parsing it.
	capsuleSource = readFileSync(capsulePath, "utf8");
	unlinkSync(capsulePath);
	try {
		rmdirSync(dirname(capsulePath));
	} catch {
		// Directory not empty or already gone; the file itself is consumed.
	}
} catch (error) {
	process.stderr.write(`run-child: cannot read capsule ${capsulePath}: ${error?.message ?? error}\n`);
	process.exit(2);
}

let capsule;
try {
	capsule = JSON.parse(capsuleSource);
} catch (error) {
	process.stderr.write(`run-child: cannot parse capsule ${capsulePath}: ${error?.message ?? error}\n`);
	process.exit(2);
}

function envNameMatches(name, pattern) {
	if (!pattern.includes("*")) return name === pattern;
	const segments = pattern.split("*");
	let cursor = 0;
	for (let index = 0; index < segments.length; index++) {
		const segment = segments[index];
		if (index === 0) {
			if (!name.startsWith(segment)) return false;
			cursor = segment.length;
			continue;
		}
		if (index === segments.length - 1) {
			return name.slice(cursor).endsWith(segment);
		}
		const found = name.indexOf(segment, cursor);
		if (found === -1) return false;
		cursor = found + segment.length;
	}
	return true;
}

function pickBlockIdentity(blockEnv, patterns) {
	const picked = {};
	if (!Array.isArray(patterns)) return picked;
	for (const [key, value] of Object.entries(blockEnv)) {
		if (typeof value !== "string" || value === "") continue;
		if (patterns.some((pattern) => typeof pattern === "string" && envNameMatches(key, pattern))) {
			picked[key] = value;
		}
	}
	return picked;
}

function mergeEnv(parts) {
	const env = {};
	for (const part of parts) Object.assign(env, part);
	for (const key of Object.keys(env)) {
		if (key.includes("=") || key.includes("\0") || typeof env[key] !== "string") delete env[key];
	}
	return env;
}

const env = mergeEnv([capsule.parentEnv, pickBlockIdentity(process.env, capsule.blockIdentityKeys), capsule.overrides]);
// The terminal's program resume token (OSC 7577) belongs to this block's first process. A child that
// got it would register itself for the terminal to restart, so no source, frontmatter env included,
// may hand it on.
delete env.OSC7577_TOKEN;
if (!capsule.parentBlock) {
	process.stderr.write(`run-child: capsule ${capsulePath} has no parent block; refusing to start the child\n`);
	process.exit(2);
}
const block = process.env.REX_BLOCK;
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const validBlock = new RegExp(`^block:${uuid}$`, "i").test(block ?? "") && block !== capsule.parentBlock.blockId;
// Rex terminals set only REX_BLOCK; the block's session is looked up from the block itself.
let session;
if (validBlock) {
	try {
		const inspected = JSON.parse(execFileSync("rex", ["--autostart=false", "block", "inspect", block, "--json", "-s", block],
			{ encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] }));
		if (inspected?.block?.block_id === block) session = inspected.session_id;
	} catch {}
}
if (!validBlock || session !== capsule.parentBlock.sessionId ||
	(process.env.REX_SESSION !== undefined && process.env.REX_SESSION !== session)) {
	process.stderr.write("run-child: invalid Rex child identity; refusing inherited parent target\n");
	process.exit(2);
}
// The capsule must not replay the parent's block IDs, even through frontmatter overrides.
for (const key of Object.keys(env)) {
	if (/^(HERDR|CMUX|TMUX|WEZTERM|ZELLIJ|REX)/.test(key)) delete env[key];
}
for (const [key, value] of Object.entries(process.env)) {
	if (key.startsWith("REX") && typeof value === "string") env[key] = value;
}
// Rex gives every terminal its own SSH agent socket, named after the block. The parent's socket
// stops working once the parent block closes, so the child uses its own block's. A socket that is
// not the parent block's (the user's own agent, or a frontmatter value) is left alone.
const parentSock = capsule.parentEnv?.SSH_AUTH_SOCK;
const parentBlockSock = `t-${capsule.parentBlock.blockId.slice(-12).toLowerCase()}`;
if (typeof parentSock === "string" && parentSock.split("/").pop() === parentBlockSock &&
	capsule.overrides?.SSH_AUTH_SOCK === undefined) {
	if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
	else delete env.SSH_AUTH_SOCK;
}
env.REX_BLOCK = block;
env.PI_SUBAGENT_BLOCK = block;

// Pi reports its own Rex program status (OSC 7501) while it runs, but a crash or
// a timeout kill ends it before it can report the failure. This launcher is the
// block's own process, so it reports that ending in the same root record.
function reportRexError(message) {
	const msg = Buffer.from(message, "utf8").toString("base64");
	try {
		writeSync(1, `\x1b]7501;state=error:app=pi:msg=${msg}\x1b\\`);
	} catch {
		// The block is already gone; there is nothing left to show the status in.
	}
}
const childName = env.PI_SUBAGENT_NAME || "subagent";

const child = spawn(capsule.command, capsule.args, {
	cwd: capsule.cwd || undefined,
	env,
	stdio: "inherit",
});

let stopSignal;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
	process.on(signal, () => {
		stopSignal ??= signal;
		child.kill(signal);
	});
}

child.on("error", (error) => {
	process.stderr.write(`run-child: ${error?.message ?? error}\n`);
	reportRexError(`${childName} failed to start`);
	process.exit(1);
});

child.on("exit", (code, signal) => {
	// A forwarded stop is a failure even if the child then exits cleanly.
	if (signal || stopSignal) reportRexError(`${childName} was stopped by ${signal ?? stopSignal}`);
	else if (code !== 0) reportRexError(`${childName} exited with code ${code ?? "unknown"}`);
	if (signal) {
		// Re-raise with default handlers so the launcher dies by the same signal;
		// our forwarders would otherwise swallow the self-kill and exit 0.
		for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeAllListeners(name);
		process.kill(process.pid, signal);
	} else {
		process.exit(code ?? 1);
	}
});
