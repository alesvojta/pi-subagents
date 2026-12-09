import { launchBackgroundSubagent } from "../../src/launch/background.ts";
import {
	afterEach,
	assert,
	createTestDir,
	describe,
	existsSync,
	it,
	join,
	mkdirSync,
	readFileSync,
	SESSION_HEADER,
	writeExecutable,
	writeFileSync,
} from "../support/index.ts";

const TASK_TEXT = "Trace probe task text that must stay out of the trace.";

function readTrace(path: string): Array<Record<string, unknown>> {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** A project with one background agent pinned to `p/m:low`, launched from a saved parent session. */
function writeBackgroundProject(): { dir: string; parentSession: string } {
	const dir = createTestDir();
	process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
	mkdirSync(join(dir, ".pi", "agents"), { recursive: true });
	writeFileSync(
		join(dir, ".pi", "agents", "tracer.md"),
		["---", "name: tracer", "mode: background", "model: p/m", "thinking: low", "---", "You trace."].join("\n"),
	);
	const parentSession = join(dir, "parent.jsonl");
	writeFileSync(parentSession, `${JSON.stringify(SESSION_HEADER)}\n`);
	process.env.PI_SUBAGENT_PI_COMMAND = writeExecutable(createTestDir(), "quiet-pi", "#!/bin/sh\nexit 0\n");
	return { dir, parentSession };
}

async function launchTracer(dir: string, parentSession: string) {
	return launchBackgroundSubagent(
		{ name: "trace-child", title: "Trace probe", task: TASK_TEXT, agent: "tracer" },
		{
			cwd: dir,
			sessionManager: {
				getSessionFile: () => parentSession,
				getSessionId: () => "parent-session-id",
				getLeafId: () => null,
			},
		},
		{ getContextWindow: () => undefined },
	);
}

describe("launch trace", () => {
	const savedTrace = process.env.PI_SUBAGENT_TRACE_LOG;
	const savedPiCommand = process.env.PI_SUBAGENT_PI_COMMAND;
	afterEach(() => {
		if (savedTrace === undefined) delete process.env.PI_SUBAGENT_TRACE_LOG;
		else process.env.PI_SUBAGENT_TRACE_LOG = savedTrace;
		if (savedPiCommand === undefined) delete process.env.PI_SUBAGENT_PI_COMMAND;
		else process.env.PI_SUBAGENT_PI_COMMAND = savedPiCommand;
	});

	it("records one background.spawn event with the child's Pi args but no env or task text", async () => {
		const { dir, parentSession } = writeBackgroundProject();
		const tracePath = join(dir, "trace.jsonl");
		process.env.PI_SUBAGENT_TRACE_LOG = tracePath;

		const running = await launchTracer(dir, parentSession);

		const events = readTrace(tracePath).filter((event) => event.event === "background.spawn");
		assert.equal(events.length, 1, JSON.stringify(readTrace(tracePath)));
		const [event] = events;
		assert.equal(event.name, "trace-child");
		assert.equal(event.sessionFile, running.sessionFile);
		assert.equal(typeof event.command, "string");
		const piArgs = event.piArgs as string[];
		assert.ok(Array.isArray(piArgs), "piArgs must be the child's Pi argument list");
		assert.equal(piArgs[piArgs.indexOf("--model") + 1], "p/m:low");
		assert.ok(piArgs.some((arg) => arg.startsWith("@")), "the task travels as an @file path");
		assert.equal("env" in event, false, "the trace must not carry the child env");
		assert.doesNotMatch(JSON.stringify(event), /must stay out of the trace/);
	});

	it("writes nothing when PI_SUBAGENT_TRACE_LOG is unset", async () => {
		const { dir, parentSession } = writeBackgroundProject();
		delete process.env.PI_SUBAGENT_TRACE_LOG;

		await launchTracer(dir, parentSession);

		assert.equal(existsSync(join(dir, "trace.jsonl")), false);
	});
});
