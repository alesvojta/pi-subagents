import { chmodSync, existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, createTestDir, describe, it, readFileSync, rmSync, writeExecutable } from "../support/index.ts";
import { REX_PARENT, REX_SESSION } from "../support/rex.ts";
import {
	DEFAULT_ENV_CAPSULE_MAX_AGE_MS,
	ENV_CAPSULE_DIR_PREFIX,
	getRunChildLauncherPath,
	sweepStaleEnvCapsules,
	writeEnvCapsule,
	writeLaunchCapsule,
} from "../../src/launch/env-capsule.ts";

const parentBlock = { sessionId: REX_SESSION, blockId: REX_PARENT };

function capsuleDirOf(capsulePath: string): string {
	return capsulePath.slice(0, capsulePath.lastIndexOf("/"));
}

describe("env capsule storage", () => {
	it("writes a 0600 capsule inside a 0700 private temp dir", () => {
	 const root = createTestDir();
		const capsulePath = writeEnvCapsule(
			{
				command: "/bin/echo",
				args: ["hi"],
				parentEnv: { PARENT_VAR: "p" },
				overrides: { PI_SUBAGENT_NAME: "child" },
				blockIdentityKeys: ["TERM"],
				parentBlock,
			},
			root,
		);

		assert.ok(capsulePath.startsWith(join(root, ENV_CAPSULE_DIR_PREFIX)));
		assert.equal(statSync(capsuleDirOf(capsulePath)).mode & 0o777, 0o700);
		assert.equal(statSync(capsulePath).mode & 0o777, 0o600);

		const capsule = JSON.parse(readFileSync(capsulePath, "utf8"));
		assert.equal(capsule.command, "/bin/echo");
		assert.deepEqual(capsule.args, ["hi"]);
		assert.deepEqual(capsule.parentEnv, { PARENT_VAR: "p" });
		assert.deepEqual(capsule.overrides, { PI_SUBAGENT_NAME: "child" });
		assert.deepEqual(capsule.blockIdentityKeys, ["TERM"]);
		assert.deepEqual(capsule.parentBlock, parentBlock);

		rmSync(capsuleDirOf(capsulePath), { recursive: true, force: true });
	});

	it("enforces 0600 even under a permissive umask-style creation", () => {
		const root = createTestDir();
		const capsulePath = writeEnvCapsule(
			{ command: "x", args: [], parentEnv: {}, overrides: {}, blockIdentityKeys: [], parentBlock },
			root,
		);
		chmodSync(capsulePath, 0o644);
		// The invariant is on write; re-writing a fresh capsule still yields 0600.
		const second = writeEnvCapsule({ command: "x", args: [], parentEnv: {}, overrides: {}, blockIdentityKeys: [], parentBlock }, root);
		assert.equal(statSync(second).mode & 0o777, 0o600);
		rmSync(capsuleDirOf(capsulePath), { recursive: true, force: true });
		rmSync(capsuleDirOf(second), { recursive: true, force: true });
	});

	it("sweeps stale capsule dirs but keeps fresh ones and ignores unrelated dirs", () => {
		const root = createTestDir();
		const stale = join(root, `${ENV_CAPSULE_DIR_PREFIX}stale`);
		const fresh = join(root, `${ENV_CAPSULE_DIR_PREFIX}fresh`);
		const unrelated = join(root, "unrelated-dir");
		for (const dir of [stale, fresh, unrelated]) {
			mkdirSync(dir);
			writeFileSync(join(dir, "capsule.json"), "{}");
		}
		const oldTime = new Date(Date.now() - DEFAULT_ENV_CAPSULE_MAX_AGE_MS - 60_000);
		utimesSync(stale, oldTime, oldTime);
		const freshTime = new Date(Date.now() - 1_000);
		utimesSync(fresh, freshTime, freshTime);

		const removed = sweepStaleEnvCapsules(DEFAULT_ENV_CAPSULE_MAX_AGE_MS, root);

		assert.equal(removed, 1);
		assert.equal(statSync(fresh, { throwIfNoEntry: false }) !== undefined, true);
		assert.equal(statSync(unrelated, { throwIfNoEntry: false }) !== undefined, true);
		rmSync(root, { recursive: true, force: true });
	});

	it("sweeps safely when the tmp root does not exist", () => {
		assert.equal(sweepStaleEnvCapsules(1000, join(tmpdir(), "pi-subagent-no-such-root")), 0);
	});

	it("leaves stale non-directory entries that merely share the prefix alone", () => {
		const root = createTestDir();
		const decoy = join(root, `${ENV_CAPSULE_DIR_PREFIX}not-a-dir`);
		writeFileSync(decoy, "x");
		const oldTime = new Date(Date.now() - DEFAULT_ENV_CAPSULE_MAX_AGE_MS - 60_000);
		utimesSync(decoy, oldTime, oldTime);

		const removed = sweepStaleEnvCapsules(DEFAULT_ENV_CAPSULE_MAX_AGE_MS, root);

		assert.equal(removed, 0);
		assert.equal(statSync(decoy, { throwIfNoEntry: false }) !== undefined, true);
		rmSync(root, { recursive: true, force: true });
	});
});

describe("launch capsule", () => {
	it("exposes a packaged launcher path", () => {
		assert.ok(getRunChildLauncherPath().endsWith("run-child.mjs"));
		assert.equal(existsSync(getRunChildLauncherPath()), true);
	});

	it("builds an argv that carries only paths, and a capsule that carries the launch", () => {
		const root = createTestDir();
		const fakePi = writeExecutable(root, "fake-pi", "#!/bin/sh\nexit 0\n");
		const previous = process.env.PI_SUBAGENT_PI_COMMAND;
		process.env.PI_SUBAGENT_PI_COMMAND = fakePi;
		process.env.LEAK_PROBE = "leaky-secret-value";
		try {
			const { argv, capsulePath } = writeLaunchCapsule({
				cwd: "/some/cwd",
				piArgs: ["--session", "/tmp/s.jsonl", "@/tmp/task.md"],
				envOverrides: { PI_SUBAGENT_NAME: "child", SECRET_OVERRIDE: "override-secret" },
				parentBlock,
			});

			assert.deepEqual(argv.slice(1), [getRunChildLauncherPath(), capsulePath]);
			// The observable block argv must not carry any env material or Pi args.
			const visible = argv.join(" ");
			assert.ok(!visible.includes("leaky-secret-value"));
			assert.ok(!visible.includes("override-secret"));
			assert.ok(!visible.includes("PI_SUBAGENT_NAME"));
			assert.ok(!visible.includes("--session"));

			assert.equal(existsSync(capsulePath), true);
			assert.equal(statSync(capsulePath).mode & 0o777, 0o600);
			const capsule = JSON.parse(readFileSync(capsulePath, "utf8"));
			assert.equal(capsule.command, fakePi);
			assert.deepEqual(capsule.args, ["--session", "/tmp/s.jsonl", "@/tmp/task.md"]);
			assert.equal(capsule.cwd, "/some/cwd");
			assert.equal(capsule.overrides.PI_SUBAGENT_NAME, "child");
			assert.equal(capsule.overrides.SECRET_OVERRIDE, "override-secret");
			assert.equal(capsule.parentEnv.LEAK_PROBE, "leaky-secret-value");
			rmSync(capsulePath.slice(0, capsulePath.lastIndexOf("/")), { recursive: true, force: true });
		} finally {
			if (previous === undefined) delete process.env.PI_SUBAGENT_PI_COMMAND;
			else process.env.PI_SUBAGENT_PI_COMMAND = previous;
			delete process.env.LEAK_PROBE;
		}
	});

	it("filters the parent snapshot with deny-env patterns and strips shell bookkeeping", () => {
		const previousGlobal = process.env.PI_SUBAGENT_ENV_DENY;
		process.env.TEST_DENY_A = "a";
		process.env.TEST_KEEP_B = "b";
		process.env.PWD = "/should/not/survive";
		process.env.PI_SUBAGENT_ENV_DENY = "TEST_DENY_*";
		try {
			const { capsulePath } = writeLaunchCapsule({
				piArgs: [],
				envOverrides: {},
				denyEnv: "TEST_KEEP_B, NONEXISTENT_*",
				parentBlock,
			});
			const capsule = JSON.parse(readFileSync(capsulePath, "utf8"));
			assert.equal(capsule.parentEnv.TEST_DENY_A, undefined, "global deny must filter the snapshot");
			assert.equal(capsule.parentEnv.TEST_KEEP_B, undefined, "agent deny-env must filter the snapshot");
			assert.equal(capsule.parentEnv.PWD, undefined);
			rmSync(capsulePath.slice(0, capsulePath.lastIndexOf("/")), { recursive: true, force: true });
		} finally {
			delete process.env.TEST_DENY_A;
			delete process.env.TEST_KEEP_B;
			delete process.env.PWD;
			if (previousGlobal === undefined) delete process.env.PI_SUBAGENT_ENV_DENY;
			else process.env.PI_SUBAGENT_ENV_DENY = previousGlobal;
		}
	});
});
