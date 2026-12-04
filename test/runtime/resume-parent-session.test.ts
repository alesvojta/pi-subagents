import { resumeSubagentSession } from "../../src/runtime/resume-service.ts";
import {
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

const PARENT_ID = "0b7c1e2a-5d4f-4f3e-9a61-7c2d8e9f1a20";
const GRANDPARENT_ID = "grandparent-session-id";

async function readEnvEventually(path: string): Promise<string> {
	for (let attempt = 0; attempt < 500; attempt++) {
		if (existsSync(path)) {
			const text = readFileSync(path, "utf8");
			if (text.trim()) return text;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`Timed out waiting for ${path}`);
}

const idleResult = async () => ({ name: "", task: "", summary: "", exitCode: 0, elapsed: 0 });

async function resumedChildEnv(parentSessionId: string | undefined): Promise<string> {
	const dir = createTestDir();
	const envLog = join(dir, "env.log");
	const bin = writeExecutable(dir, "capture-pi", `#!/usr/bin/env bash\ncat > /dev/null\nprintenv | sort > '${envLog}'\n`);
	const sessionFile = join(dir, "child.jsonl");
	writeFileSync(
		sessionFile,
		`${JSON.stringify({ type: "session", version: 3, id: "child", timestamp: new Date().toISOString(), cwd: dir })}\n`,
	);
	await writeSubagentLaunchMetadataEntryForTest(sessionFile, {
		version: 1,
		timestamp: new Date().toISOString(),
		name: "resume-child",
		agent: "scout",
		mode: "background",
		sessionMode: "lineage-only",
		autoExit: true,
		parentClosePolicy: "terminate",
		async: true,
		denyTools: [],
		noContextFiles: false,
		noSession: false,
		agentConfigDir: dir,
		cwd: dir,
		boundarySystemPrompt: false,
	});
	const saved = {
		command: process.env.PI_SUBAGENT_PI_COMMAND,
		parent: process.env.PI_SUBAGENT_PARENT_SESSION,
		parentFile: process.env.PI_SUBAGENT_PARENT_SESSION_FILE,
	};
	process.env.PI_SUBAGENT_PI_COMMAND = bin;
	// The resuming parent may itself be a child: its own parent's values must not leak through.
	process.env.PI_SUBAGENT_PARENT_SESSION = GRANDPARENT_ID;
	process.env.PI_SUBAGENT_PARENT_SESSION_FILE = "/sessions/grandparent.jsonl";
	try {
		await resumeSubagentSession(
			{ sessionFile, task: "Resume probe.", parentSessionId },
			{
				isMuxAvailable: () => true,
				getShellReadyDelayMs: () => 0,
				watchBackgroundSubagent: idleResult,
				watchSubagent: idleResult,
				getWatcherSignal: (_running: unknown, controller: AbortController) => controller.signal,
				startWidgetRefresh: () => {},
				getContextWindow: () => undefined,
				runningSubagents: new Map(),
			},
		);
		return await readEnvEventually(envLog);
	} finally {
		for (const [key, value] of [
			["PI_SUBAGENT_PI_COMMAND", saved.command],
			["PI_SUBAGENT_PARENT_SESSION", saved.parent],
			["PI_SUBAGENT_PARENT_SESSION_FILE", saved.parentFile],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

describe("subagent_resume parent session", () => {
	it("routes a resumed child's permission asks to the resuming parent session", async () => {
		const env = await resumedChildEnv(PARENT_ID);
		assert.match(env, new RegExp(`^PI_SUBAGENT_PARENT_SESSION=${PARENT_ID}$`, "m"));
		assert.match(env, /^PI_SUBAGENT_PARENT_SESSION_FILE=$/m, "lineage was set at first launch");
		assert.match(env, /^PI_SUBAGENT_AGENT=scout$/m);
	});

	it("blanks the parent session rather than inheriting a grandparent's", async () => {
		const env = await resumedChildEnv(undefined);
		assert.match(env, /^PI_SUBAGENT_PARENT_SESSION=$/m);
		assert.doesNotMatch(env, new RegExp(GRANDPARENT_ID));
	});
});
