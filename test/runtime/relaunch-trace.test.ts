import { resumeSubagentSession } from "../../src/runtime/resume-service.ts";
import { restartSubagentForTimeoutWrapUp } from "../../src/runtime/timeout-wrap-up.ts";
import { readSubagentLaunchMetadataEntries } from "../../src/session/session-files.ts";
import type { RunningSubagent } from "../../src/types.ts";
import {
	afterEach,
	assert,
	createTestDir,
	describe,
	existsSync,
	it,
	join,
	readFileSync,
	writeExecutable,
	writeFileSync,
	writeSubagentLaunchMetadataEntryForTest,
} from "../support/index.ts";
import "../support/ambient-spawn-grant.ts";
import { REX_CHILD, REX_SESSION, useFakeRex } from "../support/rex.ts";

const TASK_TEXT = "Relaunch probe task text that must stay out of the trace.";

function readTrace(path: string): Array<Record<string, unknown>> {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** The single trace event named `name`, checked to carry Pi args but no env and no task text. */
function onlyTraceEvent(tracePath: string, name: string): Record<string, unknown> & { piArgs: string[] } {
	const all = readTrace(tracePath);
	const events = all.filter((event) => event.event === name);
	assert.equal(events.length, 1, `expected one ${name} event in ${JSON.stringify(all)}`);
	const [event] = events;
	assert.ok(Array.isArray(event.piArgs), "piArgs must be the child's Pi argument list");
	assert.equal("env" in event, false, "the trace must not carry the child env");
	assert.doesNotMatch(JSON.stringify(event), /must stay out of the trace/, "the trace must not carry the task text");
	return event as Record<string, unknown> & { piArgs: string[] };
}

function argAfter(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	return index === -1 ? undefined : args[index + 1];
}

const quietResult = async () => ({ name: "", task: "", summary: "", exitCode: 0, elapsed: 0 });
const resumeRuntime = () => ({
	isInsideRex: () => true,
	watchBackgroundSubagent: quietResult,
	watchSubagent: quietResult,
	getWatcherSignal: (_running: unknown, controller: AbortController) => controller.signal,
	startWidgetRefresh: () => {},
	getContextWindow: () => undefined,
	runningSubagents: new Map<string, RunningSubagent>(),
	modelRegistry: { getAvailable: () => [{ provider: "p", id: "m", thinkingLevelMap: { high: "high" } }] },
});

/** A saved child that first ran on `p/m:low`, as in the thinking-only resume of finding 02. */
async function writeChildSession(dir: string, mode: "background" | "interactive"): Promise<string> {
	const sessionFile = join(dir, "child.jsonl");
	writeFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: "child-session",
		timestamp: new Date().toISOString(), cwd: dir })}\n`);
	await writeSubagentLaunchMetadataEntryForTest(sessionFile, {
		version: 2, timestamp: new Date().toISOString(), name: "resume-child", agent: "scout", mode,
		sessionMode: "lineage-only", autoExit: true, model: "p/m", modelRef: "p/m:low", allowModelOverride: true,
		parentClosePolicy: "terminate", launch: "async", denyTools: [], noContextFiles: false, noSession: false,
		agentConfigDir: dir, cwd: dir, boundarySystemPrompt: false,
		...(mode === "interactive" ? { rexSessionId: REX_SESSION } : {}),
	});
	return sessionFile;
}

/** The saved child from `writeChildSession`, running and due for its timeout wrap-up turn. */
async function makeWrapUpRunning(dir: string, mode: "background" | "interactive"): Promise<RunningSubagent> {
	const sessionFile = await writeChildSession(dir, mode);
	return {
		id: "wrap-child", name: "resume-child", task: TASK_TEXT, agent: "scout", mode,
		executionState: "running", deliveryState: "unawaited", parentClosePolicy: "terminate", launch: "async",
		autoExit: true, noSession: false, startTime: Date.now() - 8_000, sessionFile,
		timeoutBudget: { timeoutSeconds: 10 }, timeoutWarnThreshold: 80,
		timeoutWrapUp: { kind: "timeout", seconds: 10, threshold: 80 },
		modelRef: "p/m:low", launchMetadata: readSubagentLaunchMetadataEntries(sessionFile).at(-1),
	};
}

describe("relaunch trace", () => {
	const savedTrace = process.env.PI_SUBAGENT_TRACE_LOG;
	const savedPiCommand = process.env.PI_SUBAGENT_PI_COMMAND;
	afterEach(() => {
		if (savedTrace === undefined) delete process.env.PI_SUBAGENT_TRACE_LOG;
		else process.env.PI_SUBAGENT_TRACE_LOG = savedTrace;
		if (savedPiCommand === undefined) delete process.env.PI_SUBAGENT_PI_COMMAND;
		else process.env.PI_SUBAGENT_PI_COMMAND = savedPiCommand;
	});

	it("records one resume.spawn event with the resumed background child's model and session", async () => {
		const dir = createTestDir();
		process.env.PI_SUBAGENT_PI_COMMAND = writeExecutable(dir, "quiet-pi", "#!/bin/sh\ncat >/dev/null\n");
		const tracePath = join(dir, "trace.jsonl");
		process.env.PI_SUBAGENT_TRACE_LOG = tracePath;
		const sessionFile = await writeChildSession(dir, "background");

		await resumeSubagentSession({ sessionFile, task: TASK_TEXT, thinking: "high" }, resumeRuntime());

		const event = onlyTraceEvent(tracePath, "resume.spawn");
		assert.equal(event.name, "resume-child");
		assert.equal(event.sessionFile, sessionFile);
		assert.equal(typeof event.command, "string");
		assert.equal(argAfter(event.piArgs, "--model"), "p/m:high");
		assert.equal(argAfter(event.piArgs, "--session"), sessionFile);
	});

	it("records one resume.send event with the resumed interactive child's block, capsule, model, and session", async () => {
		useFakeRex();
		const dir = createTestDir();
		process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
		const tracePath = join(dir, "trace.jsonl");
		process.env.PI_SUBAGENT_TRACE_LOG = tracePath;
		const sessionFile = await writeChildSession(dir, "interactive");

		const running = await resumeSubagentSession({ sessionFile, task: TASK_TEXT, thinking: "high" }, resumeRuntime());
		try {
			const event = onlyTraceEvent(tracePath, "resume.send");
			assert.equal(event.name, "resume-child");
			assert.equal(event.sessionFile, sessionFile);
			assert.equal(event.blockId, REX_CHILD);
			assert.equal(typeof event.capsulePath, "string");
			assert.equal(argAfter(event.piArgs, "--model"), "p/m:high");
			assert.equal(argAfter(event.piArgs, "--session"), sessionFile);
			assert.ok(event.piArgs.at(-1)?.startsWith("@"), "the task travels as an @file path");
		} finally {
			running.disposeLaunchCapsule?.();
		}
	});

	it("records one wrapUp.spawn event with the background child's model and session", async () => {
		const dir = createTestDir();
		process.env.PI_SUBAGENT_PI_COMMAND = writeExecutable(dir, "quiet-pi", "#!/bin/sh\ncat >/dev/null\n");
		const tracePath = join(dir, "trace.jsonl");
		process.env.PI_SUBAGENT_TRACE_LOG = tracePath;
		const running = await makeWrapUpRunning(dir, "background");

		await restartSubagentForTimeoutWrapUp(running);

		const event = onlyTraceEvent(tracePath, "wrapUp.spawn");
		assert.equal(event.name, "resume-child");
		assert.equal(event.sessionFile, running.sessionFile);
		assert.equal(typeof event.command, "string");
		assert.equal(argAfter(event.piArgs, "--model"), "p/m:low");
		assert.equal(argAfter(event.piArgs, "--session"), running.sessionFile);
	});

	it("records one wrapUp.send event with the interactive child's block, capsule, model, and session", async () => {
		useFakeRex();
		const dir = createTestDir();
		process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
		const tracePath = join(dir, "trace.jsonl");
		process.env.PI_SUBAGENT_TRACE_LOG = tracePath;
		const running = await makeWrapUpRunning(dir, "interactive");

		try {
			await restartSubagentForTimeoutWrapUp(running);
			const event = onlyTraceEvent(tracePath, "wrapUp.send");
			assert.equal(event.name, "resume-child");
			assert.equal(event.sessionFile, running.sessionFile);
			assert.equal(event.blockId, REX_CHILD);
			assert.equal(typeof event.capsulePath, "string");
			assert.equal(argAfter(event.piArgs, "--model"), "p/m:low");
			assert.equal(argAfter(event.piArgs, "--session"), running.sessionFile);
			assert.ok(event.piArgs.at(-1)?.startsWith("@"), "the wrap-up prompt travels as an @file path");
		} finally {
			running.disposeLaunchCapsule?.();
		}
	});

	it("writes nothing when PI_SUBAGENT_TRACE_LOG is unset", async () => {
		const dir = createTestDir();
		process.env.PI_SUBAGENT_PI_COMMAND = writeExecutable(dir, "quiet-pi", "#!/bin/sh\ncat >/dev/null\n");
		delete process.env.PI_SUBAGENT_TRACE_LOG;
		const running = await makeWrapUpRunning(dir, "background");

		await resumeSubagentSession({ sessionFile: running.sessionFile, task: TASK_TEXT, thinking: "high" }, resumeRuntime());
		await restartSubagentForTimeoutWrapUp(running);

		assert.equal(existsSync(join(dir, "trace.jsonl")), false);
	});
});
