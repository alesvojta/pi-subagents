import { join } from "node:path";
import { waitForChildExit } from "../../src/runtime/child-exit.ts";
import { assert, createTestDir, describe, existsSync, it, rmSync, writeFileSync } from "../support/index.ts";
import { ownedChild, REX_CHILD, useFakeRex } from "../support/rex.ts";

describe("waitForChildExit", () => {
	it("returns a done result from the session exit sidecar", async () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		writeFileSync(sessionFile, "");
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "done" }));

		try {
			const result = await waitForChildExit(ownedChild(), new AbortController().signal, {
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
			const result = await waitForChildExit(ownedChild(), new AbortController().signal, {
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

		const result = await waitForChildExit(ownedChild(), new AbortController().signal, { interval: 10, sessionFile });
		assert.deepEqual(result, { reason: "done", exitCode: 0 });
		assert.equal(existsSync(`${sessionFile}.exit`), false);
	});
});
