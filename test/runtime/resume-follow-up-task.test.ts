import { resumeSubagentSession } from "../../src/runtime/resume-service.ts";
import type { RunningSubagent } from "../../src/types.ts";
import {
	assert,
	createTestDir,
	describe,
	it,
	join,
	readFileSync,
	writeFileSync,
	writeSubagentLaunchMetadataEntryForTest,
} from "../support/index.ts";
import "../support/ambient-spawn-grant.ts";
import { lastRexLaunch, REX_SESSION, useFakeRex } from "../support/rex.ts";

const quietResult = async () => ({ name: "", task: "", summary: "", exitCode: 0, elapsed: 0 });
const resumeRuntime = () => ({
	isMuxAvailable: () => true,
	getShellReadyDelayMs: () => 0,
	watchBackgroundSubagent: quietResult,
	watchSubagent: quietResult,
	getWatcherSignal: (_running: unknown, controller: AbortController) => controller.signal,
	startWidgetRefresh: () => {},
	getContextWindow: () => undefined,
	runningSubagents: new Map<string, RunningSubagent>(),
});

/** Resume a saved interactive Rex child with a follow-up task; returns the capsule the new block's runner got. */
async function resumeRexChild(task: string, extra: Record<string, unknown> = {}) {
	const rex = useFakeRex();
	const dir = createTestDir();
	process.env.PI_ARTIFACT_PROJECT_ROOT = join(dir, "artifacts");
	const sessionFile = join(dir, "child.jsonl");
	writeFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: "child-session",
		timestamp: new Date().toISOString(), cwd: dir })}\n`);
	await writeSubagentLaunchMetadataEntryForTest(sessionFile, {
		version: 1, timestamp: new Date().toISOString(), name: "resume-child", agent: "scout", mode: "interactive",
		sessionMode: "fork", autoExit: true, parentClosePolicy: "terminate", async: true, denyTools: [],
		noContextFiles: false, noSession: false, agentConfigDir: dir, cwd: dir, boundarySystemPrompt: false,
		muxBackend: "rex", rexSessionId: REX_SESSION, ...extra,
	});
	const running = await resumeSubagentSession({ sessionFile, task }, resumeRuntime());
	try {
		const { argv, capsulePath } = lastRexLaunch(rex.calls());
		const capsule: { args: string[]; overrides: Record<string, string> } = JSON.parse(readFileSync(capsulePath, "utf8"));
		return { calls: rex.calls(), argv, capsule };
	} finally {
		running.disposeLaunchCapsule?.();
	}
}

describe("subagent_resume follow-up task in Rex", () => {
	it("expands follow-up task placeholders when original launch opted in", async () => {
		const { capsule } = await resumeRexChild("Follow-up marker: !`printf resume-marker`", { taskExpansion: "shell" });
		const taskArg = capsule.args.find((arg) => arg.startsWith("@"));
		assert.ok(taskArg, "expected capsule argv to carry the @task artifact");
		const artifact = readFileSync(taskArg.slice(1), "utf8");
		assert.match(artifact, /Follow-up marker: resume-marker/);
		assert.doesNotMatch(artifact, /!`printf resume-marker`/);
	});

	it("passes follow-up task as an @artifact startup prompt instead of typing into the block", async () => {
		const { calls, argv, capsule } = await resumeRexChild("follow up\nwith newline", { blocking: false });
		const taskArg = capsule.args.find(
			(arg) => arg.startsWith("@") && arg.includes("child-session") && arg.includes("resume-child"),
		);
		assert.ok(taskArg, "expected capsule argv to carry the @task artifact");
		assert.match(readFileSync(taskArg.slice(1), "utf8"), /follow up\nwith newline/);
		assert.ok(!calls.some((call) => call[1] === "send" || call[1] === "send-key"), "nothing may be typed into the block");
		assert.equal(argv.length, 3, "the block command must be only the capsule runner");
		assert.doesNotMatch(argv.join(" "), /follow up|PI_SUBAGENT_[A-Z_]+=/, "the block command must not carry the task or env material");
	});
});
