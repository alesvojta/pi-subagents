import type { AgentDefaults } from "../../src/agents/definitions.ts";
import { classifyAssistantMessageForMixedBatch } from "../../src/runtime/batch-classifier.ts";
import { setOneWayNoticeSink } from "../../src/runtime/one-way-notice.ts";
import { routeSubagentOutcome } from "../../src/runtime/result-router.ts";
import { wireSubagentSteerBack } from "../../src/runtime/running-registry.ts";
import { isSubagentBatchBlocking } from "../../src/runtime/state.ts";
import { peekSubagentForTool } from "../../src/tools/subagent-peek.ts";
import type { RunningSubagent, SubagentResult } from "../../src/types.ts";
import {
	afterEach,
	assert,
	describe,
	getCompletedSubagentResultForTest,
	getLaunchedSubagentResultForTest,
	getSubagentBatchStopMetadataForTest,
	it,
	markSubagentBatchBlockingForTest,
	resetSubagentStateForTest,
	setRunningSubagentForTest,
	shouldAwaitSubagentLaunchForTest,
} from "../support/index.ts";

type LaunchToolResult = {
	content: Array<{ text: string }>;
	details: { status?: string; launch?: string };
	terminate?: true;
};

function makeRunning(overrides: Partial<RunningSubagent> = {}): RunningSubagent {
	return {
		id: "child-one-way",
		name: "notes-scribe",
		task: "Write the notes",
		mode: "background",
		executionState: "running",
		deliveryState: "unawaited",
		parentClosePolicy: "terminate",
		blocking: false,
		launch: "one-way",
		startTime: Date.now(),
		sessionFile: "/tmp/child-one-way.jsonl",
		...overrides,
	};
}

function makeResult(overrides: Partial<SubagentResult> = {}): SubagentResult {
	return {
		name: "notes-scribe",
		task: "Write the notes",
		summary: "Wrote .scratch/notes/runtime.md with four findings.",
		summarySource: "subagent",
		sessionFile: "/tmp/child-one-way.jsonl",
		exitCode: 0,
		elapsed: 12,
		...overrides,
	};
}

function captureNotices() {
	const notices: Array<{ message: string; level: string }> = [];
	setOneWayNoticeSink((message, level) => notices.push({ message, level }));
	return notices;
}

function route(running: RunningSubagent, result: SubagentResult) {
	const sent: unknown[] = [];
	const routed = routeSubagentOutcome({
		pi: { sendMessage: (message: unknown) => sent.push(message) },
		running,
		result,
		formatElapsed: (seconds) => `${seconds}s`,
		updateWidget: () => {},
	});
	return { sent, routed };
}

describe("one-way launches", () => {
	afterEach(() => {
		setOneWayNoticeSink(undefined);
		resetSubagentStateForTest();
	});

	it("returns a started result that says no result will come, without stopping the parent", async () => {
		const running = makeRunning();
		setRunningSubagentForTest(running);
		const result = (await getLaunchedSubagentResultForTest(running)) as LaunchToolResult;
		assert.equal(result.details.status, "started");
		assert.equal(result.details.launch, "one-way");
		assert.equal(result.terminate, undefined);
		assert.deepEqual(getSubagentBatchStopMetadataForTest(), {});
		const text = result.content[0].text;
		assert.match(text, /launched one-way/);
		assert.match(text, /No result will reach this chat/);
		assert.match(text, /Continue your own work/);
		assert.doesNotMatch(text, /delivered automatically/);
	});

	it("is not awaited because a sibling tool made the batch blocking", () => {
		markSubagentBatchBlockingForTest();
		assert.equal(shouldAwaitSubagentLaunchForTest(makeRunning()), false);
		assert.equal(shouldAwaitSubagentLaunchForTest(makeRunning({ launch: "async" })), true);
	});

	it("waits in a headless parent but returns only a short status", async () => {
		const running = makeRunning({
			blocking: true,
			completionPromise: Promise.resolve(makeResult()),
		});
		setRunningSubagentForTest(running);
		const result = (await getLaunchedSubagentResultForTest(running)) as LaunchToolResult;
		const text = result.content[0].text;
		assert.equal(result.details.status, "completed");
		assert.match(text, /One-way child "notes-scribe" completed \(12s\)/);
		assert.match(text, /result is not part of this chat/);
		assert.doesNotMatch(text, /four findings/);
		assert.equal(result.details.launch, "one-way");
		assert.doesNotMatch(JSON.stringify(result.details), /four findings/);
	});

	it("keeps the failure reason in the short headless status", async () => {
		const running = makeRunning({
			blocking: true,
			completionPromise: Promise.resolve(makeResult({ exitCode: 1, summary: "Boom", errorMessage: "provider 500" })),
		});
		setRunningSubagentForTest(running);
		const text = ((await getLaunchedSubagentResultForTest(running)) as LaunchToolResult).content[0].text;
		assert.match(text, /One-way child "notes-scribe" failed/);
		assert.match(text, /provider 500/);
	});

	it("does not send a successful report to the parent and stays silent in the UI", () => {
		const notices = captureNotices();
		const running = makeRunning();
		setRunningSubagentForTest(running);
		const { sent } = route(running, makeResult());
		assert.deepEqual(sent, []);
		assert.deepEqual(notices, []);
	});

	it("keeps the finished result for the user's overlay but never shows it to a model peek", async () => {
		const running = makeRunning();
		setRunningSubagentForTest(running);
		const runningPeek = await peekSubagentForTool(running.id);
		assert.match(runningPeek.text, /launched one-way; its result never reaches this chat/);
		assert.equal(runningPeek.polling, false);
		route(running, makeResult());
		assert.equal(getCompletedSubagentResultForTest(running.id)?.status, "completed");
		const finishedPeek = await peekSubagentForTool(running.id);
		assert.match(finishedPeek.text, /launched one-way/);
		assert.doesNotMatch(finishedPeek.text, /four findings/);
	});

	it("shows a failure as a UI notice instead of a chat message", () => {
		const notices = captureNotices();
		const running = makeRunning();
		setRunningSubagentForTest(running);
		const { sent } = route(running, makeResult({ exitCode: 1, summary: "Could not write the file." }));
		assert.deepEqual(sent, []);
		assert.equal(notices.length, 1);
		assert.equal(notices[0].level, "error");
		assert.match(notices[0].message, /One-way child "notes-scribe" failed/);
		assert.match(notices[0].message, /Could not write the file/);
	});

	it("shows a timeout stop as a warning notice", () => {
		const notices = captureNotices();
		const running = makeRunning();
		setRunningSubagentForTest(running);
		route(running, makeResult({ exitCode: 1, timedOut: "timeout", timedOutAfter: 300 }));
		assert.equal(notices[0]?.level, "warning");
		assert.match(notices[0]?.message ?? "", /stopped by its timeout/);
	});

	it("shows a watcher error as a UI notice instead of a chat message", async () => {
		const notices = captureNotices();
		const sent: unknown[] = [];
		const running = makeRunning();
		setRunningSubagentForTest(running);
		const failed = Promise.reject(new Error("watcher lost the child"));
		wireSubagentSteerBack(
			{ sendMessage: (message: unknown) => sent.push(message) } as never,
			running,
			failed,
			(seconds) => `${seconds}s`,
			() => {},
		);
		await failed.catch(() => {});
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(sent, []);
		assert.equal(notices[0]?.level, "error");
		assert.match(notices[0]?.message ?? "", /watcher lost the child/);
	});

	it("does not make a mixed batch blocking", () => {
		const defs = { name: "scribe", launch: "one-way" } as AgentDefaults;
		classifyAssistantMessageForMixedBatch(
			{
				role: "assistant",
				content: [
					{ type: "toolCall", name: "subagent", arguments: { agent: "scribe" } },
					{ type: "toolCall", name: "bash", arguments: { command: "ls" } },
				],
			},
			() => defs,
		);
		assert.equal(isSubagentBatchBlocking(), false);
	});
});
