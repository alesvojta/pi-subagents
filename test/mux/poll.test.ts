import { join } from "node:path";
import { __pollForExitTest__, pollForExit } from "../../src/mux/poll.ts";
import { assert, createTestDir, describe, existsSync, it, rmSync, writeFileSync } from "../support/index.ts";
import { REX_CHILD, useFakeRex } from "../support/rex.ts";

describe("pollForExit", () => {
	it("returns a done result from the session exit sidecar", async () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		writeFileSync(sessionFile, "");
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "done" }));

		try {
			const result = await pollForExit("ignored", new AbortController().signal, {
				interval: 10,
				sessionFile,
			});
			assert.equal(result.reason, "done");
			assert.equal(result.exitCode, 0);
			assert.equal(existsSync(`${sessionFile}.exit`), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns a ping result from the session exit sidecar", async () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		writeFileSync(sessionFile, "");
		writeFileSync(
			`${sessionFile}.exit`,
			JSON.stringify({
				type: "ping",
				name: "Ping Child",
				message: "Need input",
			}),
		);

		try {
			const result = await pollForExit("ignored", new AbortController().signal, {
				interval: 10,
				sessionFile,
			});
			assert.equal(result.reason, "ping");
			assert.equal(result.exitCode, 0);
			assert.deepEqual(result.ping, {
				name: "Ping Child",
				message: "Need input",
			});
			assert.equal(existsSync(`${sessionFile}.exit`), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps the session exit sidecar ahead of the Rex block exit status", async () => {
		const f = useFakeRex();
		f.setState({ lastExit: { [REX_CHILD]: { exit_code: 42 } } });
		const sessionFile = join(f.dir, "child.jsonl");
		writeFileSync(sessionFile, "");
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "done" }));

		const result = await pollForExit(REX_CHILD, new AbortController().signal, { interval: 10, sessionFile });
		assert.deepEqual(result, { reason: "done", exitCode: 0 });
		assert.equal(existsSync(`${sessionFile}.exit`), false);
	});
});

describe("interpretExitSidecar", () => {
	const { interpretExitSidecar } = __pollForExitTest__;

	it("carries the context-pressure completion reason to the parent", () => {
		// This is the only channel a --no-session child has; dropping it here
		// silently removes the parent's explanation and the resume block.
		assert.deepEqual(interpretExitSidecar({ type: "done", completionReason: "context-pressure" }), {
			reason: "done",
			exitCode: 0,
			completionReason: "context-pressure",
		});
	});

	it("does not invent a completion reason", () => {
		const decoded = interpretExitSidecar({ type: "done", outputTokens: 4 });
		assert.equal("completionReason" in decoded, false);
		assert.equal(interpretExitSidecar({ type: "done", completionReason: "bogus" }).completionReason, undefined);
	});

	it("decodes ping payloads", () => {
		assert.deepEqual(
			interpretExitSidecar({
				type: "ping",
				name: "Worker",
				message: "need help",
			}),
			{
				reason: "ping",
				exitCode: 0,
				ping: { name: "Worker", message: "need help" },
			},
		);
	});

	it("decodes done payloads", () => {
		assert.deepEqual(interpretExitSidecar({ type: "done" }), {
			reason: "done",
			exitCode: 0,
		});
	});

	it("decodes error payloads with non-zero exit code and errorMessage", () => {
		assert.deepEqual(
			interpretExitSidecar({
				type: "error",
				errorMessage: "Anthropic 529 Overloaded after 3 retries",
				stopReason: "error",
			}),
			{
				reason: "error",
				exitCode: 1,
				errorMessage: "Anthropic 529 Overloaded after 3 retries",
			},
		);
	});

	it("falls back when error payload has no errorMessage", () => {
		const result = interpretExitSidecar({ type: "error" });
		assert.equal(result.reason, "error");
		assert.equal(result.exitCode, 1);
		assert.match(result.errorMessage ?? "", /no errorMessage/);
	});

	it("treats unknown payload shapes as done", () => {
		assert.deepEqual(interpretExitSidecar({}), { reason: "done", exitCode: 0 });
	});

	it("threads outputTokens through done payloads", () => {
		assert.deepEqual(interpretExitSidecar({ type: "done", outputTokens: 42 }), {
			reason: "done",
			exitCode: 0,
			outputTokens: 42,
		});
	});

	it("threads outputTokens through error payloads", () => {
		const result = interpretExitSidecar({
			type: "error",
			errorMessage: "timeout",
			outputTokens: 17,
		});
		assert.equal(result.outputTokens, 17);
	});

	it("threads final context usage through done payloads", () => {
		assert.deepEqual(
			interpretExitSidecar({
				type: "done",
				contextTokens: 145_000,
				contextWindow: 200_000,
			}),
			{
				reason: "done",
				exitCode: 0,
				contextTokens: 145_000,
				contextWindow: 200_000,
			},
		);
	});
});
