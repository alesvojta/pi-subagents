import { closeBlock, readBlockScreen, waitForBlockExit } from "../../src/rex/blocks.ts";
import { BlockGoneError, liveRexEventStreams } from "../../src/rex/events.ts";
import { waitForChildExit } from "../../src/runtime/child-exit.ts";
import { assert, describe, it, readFileSync, writeFileSync } from "../support/index.ts";
import { ownedChild, REX_CHILD, REX_OTHER_SESSION, REX_SECOND_CHILD, REX_SESSION, useFakeRex } from "../support/rex.ts";

const REX_THIRD_CHILD = "block:33333333-3333-4333-8333-000000000002";

async function until(condition: () => boolean, what: string, ms = 3000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Tracks whether a promise settled without consuming its rejection. */
function track<T>(promise: Promise<T>) {
	const state = { settled: false, value: undefined as T | undefined, error: undefined as unknown };
	promise.then(
		(value) => { state.settled = true; state.value = value; },
		(error) => { state.settled = true; state.error = error; },
	);
	return state;
}

describe("shared Rex event stream", () => {
	it("watches N children through one rex events process and reaps it after the last exit", async () => {
		const f = useFakeRex();
		const waits = [REX_CHILD, REX_SECOND_CHILD, REX_THIRD_CHILD].map((block) =>
			waitForBlockExit(ownedChild(block), new AbortController().signal),
		);
		await until(() => f.eventPids().length === 1, "the shared stream");
		f.childExited(REX_SECOND_CHILD, 3);
		f.childExited(REX_CHILD, 0);
		f.childExited(REX_THIRD_CHILD, 300);
		assert.deepEqual(await Promise.all(waits), [0, 3, 300 % 256]);
		assert.equal(f.eventPids().length, 1, "no second subscription for the same session");
		assert.ok(!f.calls().some((call) => call.includes("wait")), "no per-child rex wait");
		assert.equal(liveRexEventStreams(), 0);
		assert.equal(isAlive(f.eventPids()[0]), false);
	});

	it("ends a wait only on events for the exact watched block in this session", async () => {
		const f = useFakeRex();
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the stream");
		f.childExited(REX_SECOND_CHILD, 9);
		f.blockClosed(REX_SECOND_CHILD);
		f.rawEvent("not json");
		f.rawEvent(JSON.stringify({ type: "session_event", payload: { session_id: "session:other", event: {
			type: "block_closed", payload: { block_id: REX_CHILD } } } }));
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(pending.settled, false);
		f.blockClosed(REX_CHILD);
		await until(() => pending.settled, "the closed block");
		assert.ok(pending.error instanceof BlockGoneError);
		assert.match((pending.error as Error).message, /closed before reporting an exit status/);
	});

	it("rejects exit statuses that are not a valid terminal status", async () => {
		const f = useFakeRex();
		const signalled = waitForBlockExit(ownedChild(), new AbortController().signal);
		await until(() => f.eventPids().length === 1, "the stream");
		f.childExited(REX_CHILD, -1);
		await assert.rejects(signalled, /terminated by a signal/);
		f.setState({ lastExit: { [REX_CHILD]: { exit_code: "0" } } });
		await assert.rejects(waitForBlockExit(ownedChild(), new AbortController().signal), /valid terminal exit status/);
	});

	it("never treats a dropped stream as an exit and reads a missed exit after reconnecting", async () => {
		const f = useFakeRex();
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the first stream");
		f.setState({ eventsError: true });
		process.kill(f.eventPids()[0], "SIGKILL");
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(pending.settled, false, "an outage is not an exit");
		// The child exits while the stream is down; only the reconnect probe can see it.
		f.setState({ lastExit: { [REX_CHILD]: { exit_code: 5 } } });
		await until(() => pending.settled, "the reconnect probe");
		assert.equal(pending.value, 5);
		assert.ok(f.calls().filter((call) => call.includes("events")).length >= 2, "it reconnected");
		assert.equal(liveRexEventStreams(), 0);
	});

	it("treats only Rex's exact not-found answer for the block as a closed block", async () => {
		const f = useFakeRex();
		f.setState({ probeError: true });
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(pending.settled, false, "a transport error in the probe is not a closed block");
		f.setState({ closedBlocks: [REX_CHILD] });
		process.kill(f.eventPids()[0], "SIGKILL");
		await until(() => pending.settled, "the reconnect probe");
		assert.ok(pending.error instanceof BlockGoneError);
	});

	it("ends waits when Rex reports the whole session missing", async () => {
		const f = useFakeRex();
		f.setState({ sessionGone: true });
		await assert.rejects(waitForBlockExit(ownedChild(), new AbortController().signal), BlockGoneError);
		assert.equal(liveRexEventStreams(), 0);
		assert.ok(f.calls().some((call) => call.includes("events") && call.includes(REX_SESSION)));
	});

	it("abort reaps even a SIGTERM-ignoring stream before rejecting", async () => {
		const f = useFakeRex();
		f.setState({ ignoreTerm: true });
		const controller = new AbortController();
		const pending = waitForBlockExit(ownedChild(), controller.signal);
		await until(() => f.eventPids().length === 1, "the stream");
		controller.abort();
		await assert.rejects(pending, /Aborted/);
		assert.equal(isAlive(f.eventPids()[0]), false);
		assert.equal(liveRexEventStreams(), 0);
	});

	it("keeps completion and ping signals ahead of the process exit", async () => {
		const f = useFakeRex();
		const sessionFile = `${f.dir}/live.jsonl`;
		const ping = waitForChildExit(ownedChild(), new AbortController().signal, { interval: 10, sessionFile });
		await until(() => f.eventPids().length === 1, "the stream");
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "ping", name: "worker", message: "Need decision now" }));
		assert.equal((await ping).reason, "ping");
		assert.equal(liveRexEventStreams(), 0);

		const done = waitForChildExit(ownedChild(), new AbortController().signal, { interval: 10_000, sessionFile });
		await until(() => f.eventPids().length === 2, "the next stream");
		// subagent_done publishes its outcome right before the process exits.
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "done", outputTokens: 9 }));
		f.childExited(REX_CHILD, 0);
		const result = await done;
		assert.equal(result.reason, "done");
		assert.equal(result.outputTokens, 9);
		assert.ok(!f.calls().some((call) => call.includes("capture")));
	});
});

describe("Rex child moved to another session", () => {
	// `rex window move --to` keeps the child running, but its old session reports the block closed.
	it("follows the block into the other session instead of calling it gone", async () => {
		const f = useFakeRex();
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the first stream");
		f.blockMoved(REX_CHILD);
		await until(() => f.eventPids().length === 2, "the other session's stream");
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(pending.settled, false, "a moved child is still running");
		f.childExited(REX_CHILD, 0, REX_OTHER_SESSION);
		await until(() => pending.settled, "the exit in the other session");
		assert.equal(pending.value, 0);
		assert.ok(f.calls().some((call) => call.includes("events") && call.includes(REX_OTHER_SESSION)));
		assert.equal(liveRexEventStreams(), 0);
	});

	it("keeps watching the other children of the old session", async () => {
		const f = useFakeRex();
		const moved = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		const stayed = track(waitForBlockExit(ownedChild(REX_SECOND_CHILD), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the shared stream");
		f.blockMoved(REX_CHILD);
		await until(() => f.eventPids().length === 2, "the other session's stream");
		f.childExited(REX_SECOND_CHILD, 4);
		f.childExited(REX_CHILD, 6, REX_OTHER_SESSION);
		await until(() => moved.settled && stayed.settled, "both exits");
		assert.deepEqual([moved.value, stayed.value], [6, 4]);
		assert.equal(liveRexEventStreams(), 0);
	});

	it("finds a child that moved while nobody watched, as after a reload", async () => {
		const f = useFakeRex();
		f.setState({ moved: { [REX_CHILD]: REX_OTHER_SESSION } });
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the stream");
		assert.ok(f.calls().some((call) => call.includes("events") && call.includes(REX_OTHER_SESSION)));
		f.childExited(REX_CHILD, 2, REX_OTHER_SESSION);
		await until(() => pending.settled, "the exit");
		assert.equal(pending.value, 2);
	});

	it("reads and closes the moved child's block in its new session", () => {
		const f = useFakeRex();
		f.setState({ moved: { [REX_CHILD]: REX_OTHER_SESSION }, screen: "moved screen" });
		assert.match(readBlockScreen(ownedChild()), /moved screen/);
		closeBlock(ownedChild());
		const state = JSON.parse(readFileSync(f.state, "utf8"));
		assert.deepEqual(state.closeCalls, [[REX_CHILD, REX_OTHER_SESSION]]);
	});

	it("still reports a block that closed and is in no session", async () => {
		const f = useFakeRex();
		const pending = track(waitForBlockExit(ownedChild(), new AbortController().signal));
		await until(() => f.eventPids().length === 1, "the stream");
		f.updateState(() => ({ closedBlocks: [REX_CHILD] }));
		f.blockClosed(REX_CHILD);
		await until(() => pending.settled, "the closed block");
		assert.ok(pending.error instanceof BlockGoneError);
		assert.equal(f.eventPids().length, 1, "no stream for a block that is gone");
	});

	it("abort after a move reaps the other session's stream", async () => {
		const f = useFakeRex();
		const controller = new AbortController();
		const pending = waitForBlockExit(ownedChild(), controller.signal);
		await until(() => f.eventPids().length === 1, "the first stream");
		f.blockMoved(REX_CHILD);
		await until(() => f.eventPids().length === 2, "the other session's stream");
		controller.abort();
		await assert.rejects(pending, /Aborted/);
		assert.equal(liveRexEventStreams(), 0);
		assert.equal(isAlive(f.eventPids()[1]), false);
	});
});
