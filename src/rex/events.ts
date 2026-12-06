import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { RexBlock } from "./identity.ts";

/**
 * One `rex events` subscription per Rex session replaces a `rex wait` process
 * per child. The stream only ever ends a wait on an exact answer about the
 * watched block: `child_exited`, `block_closed`, a probe reporting the block
 * missing, or the session itself missing. A dropped stream is never an exit;
 * it reconnects with backoff and probes `last_exit` for what it may have missed.
 *
 * `rex window move --to` carries a window, with its programs still running, into
 * another session, and the old session reports its blocks closed. So a block
 * that leaves a session is looked up by its own ID first: a block that lives on
 * elsewhere is watched through that session's stream, and only a block that is
 * in no session ends the wait as gone.
 */

const execAsync = promisify(execFile);
const PROBE_OPTIONS = { encoding: "utf8" as const, timeout: 15_000, maxBuffer: 1024 * 1024 };
/** Rex does not acknowledge a subscription, so probe again once it has had time to start. */
const SUBSCRIBE_SETTLE_MS = 500;
const RECONNECT_MIN_MS = 250;
const RECONNECT_MAX_MS = 10_000;
const KILL_GRACE_MS = 250;

/** The block is in no Rex session: Rex answered `not found` for exactly that block. */
export class BlockGoneError extends Error {
	constructor(blockId: string, detail: string) {
		super(`Rex block ${blockId} ${detail}`);
		this.name = "BlockGoneError";
	}
}

interface Waiter {
	resolve: (exitCode: number) => void;
	reject: (error: Error) => void;
	/** The stream that holds this waiter now; a moved block changes it. Null while the block is looked up. */
	stream: SessionStream | null;
	done: boolean;
}

interface SessionStream {
	sessionId: string;
	waiters: Map<string, Set<Waiter>>;
	child: ChildProcess | null;
	closed: Promise<void> | null;
	reconnectTimer: ReturnType<typeof setTimeout> | null;
	settleTimer: ReturnType<typeof setTimeout> | null;
	failures: number;
}

const streams = new Map<string, SessionStream>();

/** The subset of `rex events --json` lines this stream reads. */
interface RexStreamLine {
	type?: string;
	payload?: {
		session_id?: string;
		event?: { type?: string; payload?: { block_id?: unknown; name?: string; payload?: unknown } };
	};
}

/** Rex reports a signal death as -1 and reduces statuses above 255 like a shell. */
function exitStatus(payload: unknown): number | Error {
	const code = (payload as { exit_code?: unknown } | null)?.exit_code;
	if (typeof code !== "number" || !Number.isSafeInteger(code)) return new Error("Rex did not report a valid terminal exit status");
	if (code < 0) return new Error("Rex child was terminated by a signal before reporting an exit status");
	return code % 256;
}

function settle(stream: SessionStream, blockId: string, outcome: number | Error): void {
	const waiters = stream.waiters.get(blockId);
	if (!waiters) return;
	stream.waiters.delete(blockId);
	const stopped = stream.waiters.size === 0 ? stopStream(stream) : Promise.resolve();
	// Deliver only after the last subscription is reaped, so a finished watcher leaves no process.
	void stopped.then(() => {
		for (const waiter of waiters) {
			if (typeof outcome === "number") waiter.resolve(outcome);
			else waiter.reject(outcome);
		}
	});
}

function blockClosed(blockId: string): BlockGoneError {
	return new BlockGoneError(blockId, "closed before reporting an exit status");
}

/** The session that holds the block now, through its own ID; null when Rex has no such block. */
async function locateBlock(blockId: string): Promise<string | null> {
	try {
		const { stdout } = await execAsync("rex", ["--autostart=false", "block", "inspect", blockId, "--json", "-s", blockId], PROBE_OPTIONS);
		const value = JSON.parse(stdout);
		return value?.block?.block_id === blockId && typeof value?.session_id === "string" ? value.session_id : null;
	} catch {
		return null;
	}
}

/** The block left this session: follow it to the session that holds it now, or end the wait as gone. */
function leftSession(stream: SessionStream, blockId: string): void {
	const waiters = stream.waiters.get(blockId);
	if (!waiters) return;
	stream.waiters.delete(blockId);
	for (const waiter of waiters) waiter.stream = null;
	const stopped = stream.waiters.size === 0 ? stopStream(stream) : Promise.resolve();
	void Promise.all([locateBlock(blockId), stopped]).then(([sessionId]) => {
		const live = [...waiters].filter((waiter) => !waiter.done);
		if (live.length === 0) return;
		if (sessionId && sessionId !== stream.sessionId) attach(sessionId, blockId, live);
		else for (const waiter of live) waiter.reject(blockClosed(blockId));
	});
}

function handleEvent(stream: SessionStream, line: string): void {
	let value: RexStreamLine;
	try {
		value = JSON.parse(line);
	} catch {
		return;
	}
	if (value?.type !== "session_event" || value.payload?.session_id !== stream.sessionId) return;
	const event = value.payload.event;
	const blockId = event?.payload?.block_id;
	if (!event || typeof blockId !== "string" || !stream.waiters.has(blockId)) return;
	if (event.type === "block_event" && event.payload?.name === "child_exited") {
		settle(stream, blockId, exitStatus(event.payload.payload));
	} else if (event.type === "block_closed") {
		leftSession(stream, blockId);
	}
}

async function probe(stream: SessionStream, blockId: string): Promise<void> {
	if (streams.get(stream.sessionId) !== stream || !stream.waiters.has(blockId)) return;
	try {
		const { stdout } = await execAsync(
			"rex",
			["--autostart=false", "block", "call", "-b", blockId, "process", "-s", stream.sessionId],
			PROBE_OPTIONS,
		);
		const lastExit = JSON.parse(stdout)?.last_exit;
		if (lastExit != null) settle(stream, blockId, exitStatus(lastExit));
	} catch (error) {
		const stderr = String((error as { stderr?: unknown }).stderr ?? "");
		if (stderr.includes(`block target "${blockId}" not found`)) leftSession(stream, blockId);
		// Anything else is a transport problem; the stream or the next reconnect answers later.
	}
}

function probeAll(stream: SessionStream): void {
	for (const blockId of [...stream.waiters.keys()]) void probe(stream, blockId);
}

function startStream(stream: SessionStream): void {
	stream.reconnectTimer = null;
	const child = spawn("rex", ["--autostart=false", "events", "-s", stream.sessionId, "--json"], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	stream.child = child;
	stream.closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
	let buffered = "";
	let stderr = "";
	let delivered = false;
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		delivered = true;
		buffered += chunk;
		const lines = buffered.split("\n");
		buffered = lines.pop() ?? "";
		for (const line of lines) if (line.trim()) handleEvent(stream, line);
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr = (stderr + chunk).slice(-4096);
	});
	child.once("error", () => {});
	child.once("close", () => {
		if (stream.child !== child) return;
		stream.child = null;
		if (stream.waiters.size === 0) return;
		if (stderr.includes(`session target "${stream.sessionId}" not found`)) {
			// The whole session is gone. Its blocks are gone with it, unless one had moved out first.
			for (const blockId of [...stream.waiters.keys()]) leftSession(stream, blockId);
			return;
		}
		stream.failures = delivered ? 1 : stream.failures + 1;
		const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** (stream.failures - 1));
		stream.reconnectTimer = setTimeout(() => startStream(stream), delay);
	});
	probeAll(stream);
	if (stream.settleTimer) clearTimeout(stream.settleTimer);
	stream.settleTimer = setTimeout(() => {
		stream.settleTimer = null;
		probeAll(stream);
	}, SUBSCRIBE_SETTLE_MS);
}

function stopStream(stream: SessionStream): Promise<void> {
	if (streams.get(stream.sessionId) === stream) streams.delete(stream.sessionId);
	if (stream.reconnectTimer) clearTimeout(stream.reconnectTimer);
	if (stream.settleTimer) clearTimeout(stream.settleTimer);
	stream.reconnectTimer = null;
	stream.settleTimer = null;
	const child = stream.child;
	const closed = stream.closed ?? Promise.resolve();
	stream.child = null;
	if (!child || child.exitCode !== null || child.signalCode !== null) return closed;
	child.kill("SIGTERM");
	const killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
	return closed.then(() => clearTimeout(killTimer));
}

/** Add waiters for a block to its session's stream, starting the stream or catching an exit it already missed. */
function attach(sessionId: string, blockId: string, waiters: Waiter[]): void {
	let stream = streams.get(sessionId);
	const isNew = !stream;
	if (!stream) {
		stream = {
			sessionId,
			waiters: new Map(),
			child: null,
			closed: null,
			reconnectTimer: null,
			settleTimer: null,
			failures: 0,
		};
		streams.set(sessionId, stream);
	}
	const owner = stream;
	const held = owner.waiters.get(blockId) ?? new Set<Waiter>();
	for (const waiter of waiters) {
		waiter.stream = owner;
		held.add(waiter);
	}
	owner.waiters.set(blockId, held);
	if (isNew) startStream(owner);
	else {
		// The stream may have started before this child; catch an exit it already missed.
		void probe(owner, blockId);
		setTimeout(() => void probe(owner, blockId), SUBSCRIBE_SETTLE_MS).unref?.();
	}
}

/** Resolves with the child's exit status; rejects on abort or when the block is gone. */
export function watchRexChildExit(target: RexBlock, signal: AbortSignal): Promise<number> {
	if (signal.aborted) return Promise.reject(new Error("Aborted while waiting for Rex child"));
	let waiter!: Waiter;
	const pending = new Promise<number>((resolve, reject) => {
		const finish = () => {
			waiter.done = true;
			signal.removeEventListener("abort", onAbort);
		};
		waiter = {
			resolve: (code) => {
				finish();
				resolve(code);
			},
			reject: (error) => {
				finish();
				reject(error);
			},
			stream: null,
			done: false,
		};
		function onAbort() {
			waiter.done = true;
			const owner = waiter.stream;
			const waiters = owner?.waiters.get(target.blockId);
			waiters?.delete(waiter);
			if (owner && waiters?.size === 0) owner.waiters.delete(target.blockId);
			const stopped = owner && owner.waiters.size === 0 ? stopStream(owner) : Promise.resolve();
			void stopped.then(() => reject(new Error("Aborted while waiting for Rex child")));
		}
		signal.addEventListener("abort", onAbort, { once: true });
	});
	attach(target.sessionId, target.blockId, [waiter]);
	return pending;
}

/** Test and shutdown visibility: how many `rex events` processes are alive. */
export function liveRexEventStreams(): number {
	return [...streams.values()].filter((stream) => stream.child).length;
}

process.once("exit", () => {
	for (const stream of streams.values()) stream.child?.kill("SIGKILL");
});
