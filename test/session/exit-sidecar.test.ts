import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	clearSubagentExitSidecar,
	consumeSubagentExitSignal,
	getSubagentExitSidecarPath,
	interpretExitSidecar,
	writeSubagentExitSidecar,
} from "../../src/session/exit-sidecar.ts";
import { assert, createTestDir } from "../support/index.ts";

describe("subagent exit sidecars", () => {
	it("stores exit sidecars next to the child session and consumes them once", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);
		writeFileSync(sessionFile, "");
		writeFileSync(exitFile, JSON.stringify({ type: "done", outputTokens: 7 }));

		assert.equal(exitFile, `${sessionFile}.exit`);
		assert.deepEqual(consumeSubagentExitSignal(sessionFile), {
			reason: "done",
			exitCode: 0,
			outputTokens: 7,
		});
		assert.equal(existsSync(exitFile), false);
		assert.equal(consumeSubagentExitSignal(sessionFile), null);
	});

	it("supersedes only existing error signals when requested", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);

		for (const replacement of [
			{ type: "done", outputTokens: 8 },
			{ type: "ping", message: "help" },
		]) {
			writeFileSync(exitFile, JSON.stringify({ type: "error", errorMessage: "transient" }));
			writeSubagentExitSidecar(sessionFile, replacement, { supersede: true });
			assert.deepEqual(JSON.parse(readFileSync(exitFile, "utf8")), replacement);
		}
	});

	it("never supersedes existing done or ping signals", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);

		for (const existing of [{ type: "done" }, { type: "ping", message: "help" }]) {
			writeFileSync(exitFile, JSON.stringify(existing));
			writeSubagentExitSidecar(sessionFile, { type: "done", outputTokens: 8 }, { supersede: true });
			assert.deepEqual(JSON.parse(readFileSync(exitFile, "utf8")), existing);
		}
	});

	it("replaces an unreadable sidecar with a genuine completion", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);
		const completion = { type: "done", outputTokens: 8 };
		writeFileSync(exitFile, "{truncated");

		writeSubagentExitSidecar(sessionFile, completion, { supersede: true });

		assert.deepEqual(JSON.parse(readFileSync(exitFile, "utf8")), completion);
	});

	it("keeps first-write-wins behavior by default", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);
		const error = { type: "error", errorMessage: "failure" };
		writeFileSync(exitFile, JSON.stringify(error));

		writeSubagentExitSidecar(sessionFile, { type: "done" });

		assert.deepEqual(JSON.parse(readFileSync(exitFile, "utf8")), error);
	});

	it("clears stale sidecars before reusing a session path", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "resumed-child.jsonl");
		const exitFile = getSubagentExitSidecarPath(sessionFile);
		writeFileSync(sessionFile, "");
		writeFileSync(exitFile, JSON.stringify({ type: "done", outputTokens: 99 }));

		clearSubagentExitSidecar(sessionFile);

		assert.equal(existsSync(exitFile), false);
		assert.equal(consumeSubagentExitSignal(sessionFile), null);
		writeFileSync(exitFile, JSON.stringify({ type: "done", outputTokens: 3 }));
		assert.equal(readFileSync(exitFile, "utf8"), JSON.stringify({ type: "done", outputTokens: 3 }));
	});
});

describe("interpretExitSidecar", () => {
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
