import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, createTestDir, describe, it, readFileSync, rmSync } from "../support/index.ts";
import { BLOCK_IDENTITY_ENV_PATTERNS } from "../../src/launch/child-env.ts";
import { writeEnvCapsule } from "../../src/launch/env-capsule.ts";

const LAUNCHER_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "launch", "run-child.mjs");

const REX_SESSION = "session:01a1c6d7-7755-7140-bb2a-7098f9285fb7";
const REX_PARENT = "block:01a1d450-d632-79d3-9907-fcf30096048e";
const REX_CHILD = "block:01a1d456-8215-7be2-b39c-a71f51c3e0ca";
const PARENT_BLOCK = { sessionId: REX_SESSION, blockId: REX_PARENT };
// Rex terminals set only REX_BLOCK; the launcher looks the block's session up from it.
const fakeRexDir = createTestDir();
writeFileSync(join(fakeRexDir, "rex"), `#!${process.execPath}\nconst block = process.argv[5];\n` +
	`console.log(JSON.stringify({ session_id: ${JSON.stringify(REX_SESSION)}, block: { block_id: block } }));\n`, { mode: 0o700 });
/** The environment Rex gives the child's block: its own block ID and a `rex` CLI that knows it. */
const BLOCK_ENV = { REX_BLOCK: REX_CHILD, PATH: `${fakeRexDir}:${process.env.PATH ?? "/usr/bin"}` };

function runLauncher(capsule: Parameters<typeof writeEnvCapsule>[0], blockEnv: Record<string, string>) {
	const root = createTestDir();
	const capsulePath = writeEnvCapsule(capsule, root);
	const result = spawnSync(process.execPath, [LAUNCHER_PATH, capsulePath], {
		env: blockEnv,
		encoding: "utf8",
		timeout: 30_000,
	});
	return { result, capsulePath, root };
}

function envDumpCommand(outFile: string): { command: string; args: string[] } {
	return {
		command: process.execPath,
		args: ["-e", "require('node:fs').writeFileSync(process.argv[1], JSON.stringify(process.env))", outFile],
	};
}

describe("run-child launcher", () => {
	it("merges parent snapshot, block identity, and overrides in precedence order", () => {
		const outFile = join(createTestDir(), "env.json");
		const { result, capsulePath, root } = runLauncher(
			{
				...envDumpCommand(outFile),
				parentEnv: { PARENT_VAR: "parent", OPENCODE_API_KEY: "sk-parent" },
				overrides: { PARENT_VAR: "overridden", PI_SUBAGENT_NAME: "child" },
				blockIdentityKeys: [...BLOCK_IDENTITY_ENV_PATTERNS],
				parentBlock: PARENT_BLOCK,
			},
			{
				...BLOCK_ENV,
				REX_SERVER: "unix:///tmp/rex.sock",
				TERM: "screen-256color",
				DAEMON_VAR: "daemon",
			},
		);

		assert.equal(result.error, undefined, result.stderr);
		assert.equal(result.status, 0, result.stderr);
		const childEnv = JSON.parse(readFileSync(outFile, "utf8"));
		assert.equal(childEnv.PARENT_VAR, "overridden", "overrides must beat the parent snapshot");
		assert.equal(childEnv.OPENCODE_API_KEY, "sk-parent", "ambient parent env must reach the child");
		assert.equal(childEnv.REX_SERVER, "unix:///tmp/rex.sock", "block identity must come from the child block's env");
		assert.equal(childEnv.TERM, "screen-256color");
		assert.equal(childEnv.DAEMON_VAR, undefined, "non-identity block env must not leak into the child");
		assert.equal(childEnv.PI_SUBAGENT_NAME, "child");
		assert.equal(existsSync(capsulePath), false, "capsule must be unlinked after read");
		rmSync(root, { recursive: true, force: true });
	});

	it("propagates the child exit code", () => {
		const { result, root } = runLauncher(
			{ command: process.execPath, args: ["-e", "process.exit(42)"], parentEnv: {}, overrides: {}, blockIdentityKeys: [],
				parentBlock: PARENT_BLOCK },
			BLOCK_ENV,
		);
		assert.equal(result.status, 42);
		rmSync(root, { recursive: true, force: true });
	});

	it("exits with an error and no crash when the capsule is missing", () => {
		const result = spawnSync(process.execPath, [LAUNCHER_PATH, "/nonexistent/capsule.json"], {
			env: { PATH: process.env.PATH ?? "/usr/bin" },
			encoding: "utf8",
			timeout: 30_000,
		});
		assert.equal(result.status, 2);
		assert.match(result.stderr, /cannot read capsule/);
	});

	it("exits with an error when no capsule path is given", () => {
		const result = spawnSync(process.execPath, [LAUNCHER_PATH], {
			env: { PATH: process.env.PATH ?? "/usr/bin" },
			encoding: "utf8",
			timeout: 30_000,
		});
		assert.equal(result.status, 2);
		assert.match(result.stderr, /missing capsule path/);
	});

	it("mirrors child termination by signal", () => {
		const { result, root } = runLauncher(
			{ command: process.execPath, args: ["-e", "process.kill(process.pid, 'SIGTERM')"], parentEnv: {}, overrides: {}, blockIdentityKeys: [],
				parentBlock: PARENT_BLOCK },
			BLOCK_ENV,
		);
		assert.equal(result.signal, "SIGTERM");
		assert.notEqual(result.status, 0);
		rmSync(root, { recursive: true, force: true });
	});

	describe("Rex program status", () => {
		const STATUS_PREFIX = "\x1b]7501;state=error:app=pi:msg=";
		const STATUS_END = "\x1b\\";

		function runRexLauncher(args: string[]) {
			return runLauncher(
				{
					command: process.execPath,
					args,
					parentEnv: {},
					overrides: { PI_SUBAGENT_NAME: "scout" },
					blockIdentityKeys: [],
					parentBlock: PARENT_BLOCK,
				},
				BLOCK_ENV,
			);
		}

		function reportedMessage(stdout: string): string {
			const start = stdout.lastIndexOf(STATUS_PREFIX);
			assert.ok(start >= 0 && stdout.endsWith(STATUS_END), `expected an OSC 7501 error report, got ${JSON.stringify(stdout)}`);
			return Buffer.from(stdout.slice(start + STATUS_PREFIX.length, -STATUS_END.length), "base64").toString("utf8");
		}

		it("reports error when the child exits with a non-zero code", () => {
			const { result, root } = runRexLauncher(["-e", "process.exit(3)"]);
			assert.equal(result.status, 3);
			assert.equal(reportedMessage(result.stdout), "scout exited with code 3");
			rmSync(root, { recursive: true, force: true });
		});

		it("reports error when the child is killed by a signal", () => {
			const { result, root } = runRexLauncher(["-e", "process.kill(process.pid, 'SIGTERM')"]);
			assert.equal(result.signal, "SIGTERM");
			assert.equal(reportedMessage(result.stdout), "scout was stopped by SIGTERM");
			rmSync(root, { recursive: true, force: true });
		});

		it("reports a forwarded stop even when the child then exits cleanly", async () => {
			const root = createTestDir();
			const capsulePath = writeEnvCapsule({
				command: process.execPath,
				args: ["-e", "process.on('SIGTERM', () => process.exit(0)); console.log('ready'); setInterval(() => {}, 1000)"],
				parentEnv: {},
				overrides: { PI_SUBAGENT_NAME: "scout" },
				blockIdentityKeys: [],
				parentBlock: PARENT_BLOCK,
			}, root);
			const launcher = spawn(process.execPath, [LAUNCHER_PATH, capsulePath], {
				env: BLOCK_ENV,
			});
			let stdout = "";
			launcher.stdout.setEncoding("utf8");
			const ready = new Promise<void>((resolve) => launcher.stdout.on("data", (chunk: string) => {
				stdout += chunk;
				if (stdout.includes("ready")) resolve();
			}));
			const exited = new Promise<number | null>((resolve) => launcher.on("exit", (code) => resolve(code)));
			await ready;
			launcher.kill("SIGTERM");
			assert.equal(await exited, 0);
			assert.equal(reportedMessage(stdout), "scout was stopped by SIGTERM");
			rmSync(root, { recursive: true, force: true });
		});

		it("leaves a clean exit to the child's own status", () => {
			const { result, root } = runRexLauncher(["-e", "process.exit(0)"]);
			assert.equal(result.status, 0, result.stderr);
			assert.doesNotMatch(result.stdout, /7501/);
			rmSync(root, { recursive: true, force: true });
		});

		// Rex gives the block's first process (this launcher) an OSC 7577 token. A child Pi that got it
		// would register itself for Rex to resume after a server restart, which the parent's own
		// reattach of recorded children does not expect.
		it("keeps every program resume token from the child", () => {
			const outFile = join(createTestDir(), "env.json");
			const { result, root } = runLauncher(
				{
					...envDumpCommand(outFile),
					parentEnv: { OSC7577_TOKEN: "parent-token" },
					overrides: { PI_SUBAGENT_NAME: "scout", OSC7577_TOKEN: "frontmatter-token" },
					blockIdentityKeys: [...BLOCK_IDENTITY_ENV_PATTERNS],
					parentBlock: PARENT_BLOCK,
				},
				{ ...BLOCK_ENV, OSC7577_TOKEN: "block-token" },
			);
			assert.equal(result.status, 0, result.stderr);
			const childEnv = JSON.parse(readFileSync(outFile, "utf8"));
			assert.equal(childEnv.REX_BLOCK, REX_CHILD, "the child must still get its block identity");
			assert.equal(childEnv.OSC7577_TOKEN, undefined);
			rmSync(root, { recursive: true, force: true });
		});

		// Rex gives every terminal its own SSH agent socket, named `t-<last 12 hex of the block ID>`.
		describe("SSH agent socket", () => {
			const AGENT_DIR = "/Users/me/Library/Application Support/rex/agent/98b4d1cb";
			const PARENT_SOCK = `${AGENT_DIR}/t-${REX_PARENT.slice(-12)}`;
			const CHILD_SOCK = `${AGENT_DIR}/t-${REX_CHILD.slice(-12)}`;

			function childSock(parentEnv: Record<string, string>, overrides: Record<string, string>, childBlockEnv: Record<string, string>) {
				const outFile = join(createTestDir(), "env.json");
				const { result, root } = runLauncher(
					{ ...envDumpCommand(outFile), parentEnv, overrides: { PI_SUBAGENT_NAME: "scout", ...overrides },
						blockIdentityKeys: [...BLOCK_IDENTITY_ENV_PATTERNS], parentBlock: PARENT_BLOCK },
					{ ...BLOCK_ENV, ...childBlockEnv },
				);
				assert.equal(result.status, 0, result.stderr);
				rmSync(root, { recursive: true, force: true });
				return JSON.parse(readFileSync(outFile, "utf8")).SSH_AUTH_SOCK;
			}

			it("uses the child block's own socket instead of the parent block's", () => {
				assert.equal(childSock({ SSH_AUTH_SOCK: PARENT_SOCK }, {}, { SSH_AUTH_SOCK: CHILD_SOCK }), CHILD_SOCK);
			});

			it("drops the parent block's socket when the child block has none", () => {
				assert.equal(childSock({ SSH_AUTH_SOCK: PARENT_SOCK }, {}, {}), undefined);
			});

			it("keeps a socket that is not the parent block's", () => {
				const own = "/Users/me/.1password/agent.sock";
				assert.equal(childSock({ SSH_AUTH_SOCK: own }, {}, { SSH_AUTH_SOCK: CHILD_SOCK }), own);
			});

			it("keeps a frontmatter socket", () => {
				const own = "/tmp/agent.sock";
				assert.equal(childSock({ SSH_AUTH_SOCK: PARENT_SOCK }, { SSH_AUTH_SOCK: own }, { SSH_AUTH_SOCK: CHILD_SOCK }), own);
			});
		});

		it("refuses a capsule without a parent block before starting the child", () => {
			const dir = mkdtempSync(join(tmpdir(), "pi-subagent-env-"));
			const capsulePath = join(dir, "capsule.json");
			const startedFile = join(createTestDir(), "started");
			writeFileSync(capsulePath, JSON.stringify({ command: process.execPath,
				args: ["-e", "require('node:fs').writeFileSync(process.argv[1], 'started'); process.exit(3)", startedFile],
				parentEnv: {}, overrides: { PI_SUBAGENT_NAME: "scout" }, blockIdentityKeys: [] }), { mode: 0o600 });
			const result = spawnSync(process.execPath, [LAUNCHER_PATH, capsulePath], { env: BLOCK_ENV, encoding: "utf8", timeout: 30_000 });
			assert.equal(result.status, 2);
			assert.match(result.stderr, /has no parent block/);
			assert.doesNotMatch(result.stdout, /7501/);
			assert.equal(existsSync(startedFile), false, "the child must not start");
			assert.equal(existsSync(capsulePath), false, "the capsule is still consumed");
			rmSync(dir, { recursive: true, force: true });
		});
	});

	it("unlinks a malformed capsule before exiting with an error", () => {
		const dir = join(tmpdir(), `pi-subagent-env-badcaps-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(dir, { recursive: true });
		const capsulePath = join(dir, "capsule.json");
		writeFileSync(capsulePath, "{ not valid json", { mode: 0o600 });

		const result = spawnSync(process.execPath, [LAUNCHER_PATH, capsulePath], {
			env: { PATH: process.env.PATH ?? "/usr/bin" },
			encoding: "utf8",
			timeout: 30_000,
		});

		assert.equal(result.status, 2);
		assert.equal(existsSync(capsulePath), false, "malformed capsule must still be consumed");
		rmSync(dir, { recursive: true, force: true });
	});

	it("drops env keys that cannot round-trip through execve", () => {
		const outFile = join(createTestDir(), "env.json");
		const { result, root } = runLauncher(
			{
				...envDumpCommand(outFile),
				parentEnv: { "BAD=KEY": "v", FINE_KEY: "ok" },
				overrides: {},
				blockIdentityKeys: [],
				parentBlock: PARENT_BLOCK,
			},
			BLOCK_ENV,
		);

		assert.equal(result.status, 0, result.stderr);
		const childEnv = JSON.parse(readFileSync(outFile, "utf8"));
		assert.equal(childEnv["BAD=KEY"], undefined);
		assert.equal(childEnv.FINE_KEY, "ok");
		rmSync(root, { recursive: true, force: true });
	});
});
