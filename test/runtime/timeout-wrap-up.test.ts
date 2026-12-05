import { readdirSync } from "node:fs";
import { once } from "node:events";
import { restartSubagentForTimeoutWrapUp } from "../../src/runtime/timeout-wrap-up.ts";
import type { PersistedSubagentLaunchMetadata } from "../../src/session/session-files.ts";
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
} from "../support/index.ts";
import { lastRexLaunch, REX_CHILD, REX_SESSION, useFakeRex } from "../support/rex.ts";

const savedPiCommand = process.env.PI_SUBAGENT_PI_COMMAND;

async function readNonEmptyFileEventually(path: string): Promise<string> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (existsSync(path)) {
			const value = readFileSync(path, "utf8");
			if (value) return value;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`Timed out waiting for ${path}`);
}

function makeMetadata(dir: string): PersistedSubagentLaunchMetadata {
	return {
		version: 1,
		timestamp: new Date().toISOString(),
		name: "timeout-child",
		agent: "scout",
		mode: "background",
		sessionMode: "fork",
		autoExit: false,
		parentClosePolicy: "terminate",
		async: true,
		modelRef: "test/model:off",
		denyTools: [],
		spawnBudget: 2,
		spawnableAgents: true,
		noContextFiles: false,
		noSession: true,
		agentConfigDir: dir,
		cwd: dir,
		boundarySystemPrompt: true,
		timeout: 10,
		timeoutWarnThreshold: "80%",
	};
}

function makeRunning(dir: string, sessionFile: string): RunningSubagent {
	const startTime = Date.now() - 8_000;
	return {
		id: "timeout-child",
		name: "timeout-child",
		task: "Do the long task",
		agent: "scout",
		mode: "background",
		executionState: "running",
		deliveryState: "detached",
		parentClosePolicy: "terminate",
		async: true,
		autoExit: false,
		noSession: true,
		startTime,
		sessionFile,
		timeoutBudget: { timeoutSeconds: 10 },
		timeoutWarnThreshold: 80,
		timeoutWrapUp: { kind: "timeout", seconds: 10, threshold: 80 },
		modelRef: "test/model:off",
		launchMetadata: makeMetadata(dir),
	};
}

/** An interactive child that Rex launched in the fake parent session and that must now restart for wrap-up. */
function makeRexRunning(dir: string, extra: Partial<PersistedSubagentLaunchMetadata> = {}): RunningSubagent {
	const sessionFile = join(dir, "rex-child.jsonl");
	writeFileSync(sessionFile,
		`${JSON.stringify({ type: "session", version: 3, id: "child", timestamp: new Date().toISOString(), cwd: dir })}\n`);
	const running = makeRunning(dir, sessionFile);
	running.mode = "interactive";
	running.launchMetadata = { ...makeMetadata(dir), mode: "interactive", muxBackend: "rex", rexSessionId: REX_SESSION, ...extra };
	return running;
}

describe("timeout wrap-up restart", () => {
	afterEach(() => {
		if (savedPiCommand === undefined) delete process.env.PI_SUBAGENT_PI_COMMAND;
		else process.env.PI_SUBAGENT_PI_COMMAND = savedPiCommand;
	});

	it("restarts the same background session with the original deadline and a report-only prompt", async () => {
		const dir = createTestDir();
		const stdinFile = join(dir, "stdin.txt");
		const envFile = join(dir, "env.txt");
		const argvFile = join(dir, "argv.txt");
		const pi = writeExecutable(
			dir,
			"capture-pi",
			`#!/usr/bin/env bash
printf '%s' "$PI_SUBAGENT_TIMEOUT_STARTED_AT|$PI_SUBAGENT_TIMEOUT_WRAP_UP|$PI_SUBAGENT_AUTO_EXIT|$PI_SUBAGENT_SPAWN_BUDGET" > "${envFile}"
printf '%s\n' "$@" > "${argvFile}"
cat > "${stdinFile}"
`,
		);
		process.env.PI_SUBAGENT_PI_COMMAND = pi;

		const sessionFile = join(dir, "child.jsonl");
		writeFileSync(
			sessionFile,
			`${JSON.stringify({ type: "session", version: 3, id: "child", timestamp: new Date().toISOString(), cwd: dir })}\n`,
		);
		const running = makeRunning(dir, sessionFile);

		await restartSubagentForTimeoutWrapUp(running);
		assert.ok(running.childProcess);
		await once(running.childProcess!, "exit");

		assert.equal(
			await readNonEmptyFileEventually(envFile),
			`${running.startTime}|1|1|0`,
			"the continuation must keep the original clock, force auto-exit, and revoke spawning",
		);
		const argv = await readNonEmptyFileEventually(argvFile);
		assert.match(argv, /--session/);
		assert.match(argv, new RegExp(sessionFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.doesNotMatch(argv, /--no-session/);

		const prompt = await readNonEmptyFileEventually(stdinFile);
		assert.match(prompt, /process restart.*does not reset/i);
		assert.match(prompt, /conversation inherited or forked.*consumed zero seconds/i);
		assert.match(prompt, /elapsed and remaining values.*authoritative/i);
		assert.match(prompt, /interrupted your previous active operation/i);
		assert.match(prompt, /Do not retry.*tool/i);
		assert.match(prompt, /Report your result now/i);
	});

	it("closes the Rex block when wrap-up restart fails after the block was created", async () => {
		const rex = useFakeRex();
		const dir = createTestDir();
		process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
		const root = process.env.PI_SUBAGENT_ENV_CAPSULE_DIR ?? assert.fail("the test capsule root is not set");
		const before = new Set(readdirSync(root));
		const running = makeRexRunning(dir);
		// Rex creates the block and starts the runner in one call, so the only failure left after
		// creation is the restart being cancelled. Cancel as soon as the block exists.
		const created = () => rex.calls().some((call) => call[1] === "split" || (call[1] === "window" && call[2] === "new"));
		const signal = { get aborted() { return created(); }, reason: new Error("wrap-up cancelled after block creation") };

		await assert.rejects(restartSubagentForTimeoutWrapUp(running, signal as AbortSignal),
			/cancelled after block creation/);

		const closed = JSON.parse(readFileSync(rex.state, "utf8")).closeCalls ?? [];
		assert.deepEqual(closed.map(([block]: string[]) => block), [REX_CHILD], "a created wrap-up block must be closed on launch failure");
		assert.equal(running.surface, undefined);
		assert.equal(running.rexTarget, undefined);
		assert.equal(running.timeoutKillFailed, undefined);
		assert.deepEqual(readdirSync(root).filter((name) => !before.has(name)), [],
			"an unconsumed launch capsule must not survive a failed wrap-up delivery");
	});

	it("fails an interactive wrap-up outside Rex with the launch error and creates no block", async () => {
		const rex = useFakeRex();
		const dir = createTestDir();
		process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
		const running = makeRexRunning(dir);
		delete process.env.REX_BLOCK;
		delete process.env.REX_SESSION;

		await assert.rejects(restartSubagentForTimeoutWrapUp(running),
			/^Error: Interactive child "scout" needs Pi running inside Rex\. Start Pi in a Rex block, or set "mode: background" for this agent\.$/);
		assert.equal(rex.calls().some((call) => call[1] === "split" || (call[1] === "window" && call[2] === "new")), false);
		assert.equal(running.surface, undefined);
	});

	it("applies persisted deny-env to interactive Rex wrap-up children", async () => {
		const rex = useFakeRex();
		const dir = createTestDir();
		process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
		process.env.WRAP_TEST_KEEP = "kept";
		process.env.WRAP_TEST_DENIED = "secret";
		const running = makeRexRunning(dir, { denyEnv: "WRAP_TEST_DENIED" });
		try {
			await restartSubagentForTimeoutWrapUp(running);
			assert.equal(running.surface, REX_CHILD);
			const capsule = JSON.parse(readFileSync(lastRexLaunch(rex.calls()).capsulePath, "utf8"));
			assert.equal(capsule.parentEnv.WRAP_TEST_DENIED, undefined, "persisted deny-env must filter the wrap-up child env");
			assert.equal(capsule.parentEnv.WRAP_TEST_KEEP, "kept", "non-denied env must still flow");
			assert.equal(capsule.overrides.PI_SUBAGENT_AUTO_EXIT, "1", "wrap-up overrides must survive");
		} finally {
			running.disposeLaunchCapsule?.();
			delete process.env.WRAP_TEST_KEEP;
			delete process.env.WRAP_TEST_DENIED;
		}
	});
});
