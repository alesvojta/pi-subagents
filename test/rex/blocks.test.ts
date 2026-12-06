import { assert, describe, it, writeFileSync } from "../support/index.ts";
import { closeRexSurface, createRexCommandSurface, focusRexChild, readRexScreen, readRexScreenAsync, renameRexChild, RexPaneGoneError, waitForRexExit } from "../../src/rex/blocks.ts";
import { rexChildTarget } from "../../src/rex/identity.ts";
import { waitForChildExit } from "../../src/runtime/child-exit.ts";
import { REX_CHILD, REX_PARENT, REX_SESSION, useFakeRex } from "../support/rex.ts";

const mutations = (calls: string[][]) => calls.filter((args) => !args.includes("inspect") && !args.includes("capture") && !args.includes("events") &&
	!(args.includes("call") && (args.includes("size") || args.includes("process"))));

describe("Rex blocks", () => {
	it("creates exact argv beside explicit parent, preserving cwd and focus", () => {
		const f = useFakeRex();
		const argv = ["/path with spaces/node", "runner.mjs", "$(not shell); 'quoted'"];
		assert.equal(createRexCommandSurface("--Child label", argv, "/project with spaces"), REX_CHILD);
		const [call] = mutations(f.calls());
		assert.deepEqual(call, ["--autostart=false", "split", "-b", REX_PARENT, "--split", "right", "--ratio", "38", "--focus=false",
			"--keep-open", "--shell=none", "--label", "--Child label", "-c", "/project with spaces", "--json",
			"-s", REX_SESSION, "--", ...argv]);
	});

	it("never retries a failed or ambiguous creation in another backend", () => {
		for (const state of [{ splitFail: true }, { badAnchor: true }, { parentAsChild: true }]) {
			const f = useFakeRex();f.setState(state);
			assert.throws(() => createRexCommandSurface("Child", ["pi"], "/project"));
			assert.equal(mutations(f.calls()).length, 1);
		}
	});

	it("scopes capture and close to child block and refuses parent control", async () => {
		const f = useFakeRex();
		assert.match(readRexScreen(REX_CHILD), /line two/);
		assert.match(await readRexScreenAsync(REX_CHILD), /line two/);
		closeRexSurface(REX_CHILD);
		assert.throws(() => closeRexSurface(REX_PARENT), /caller's own block/);
		assert.throws(() => closeRexSurface("--all"), /Invalid Rex/);
		for (const call of mutations(f.calls())) {
			assert.equal(call[0], "--autostart=false");
			assert.equal(call[call.indexOf("-s") + 1], REX_SESSION);
			assert.ok(call.includes(REX_CHILD));
			assert.ok(!call.includes(REX_PARENT));
		}
	});

	it("protects shared window/session names and only names an identified child block", () => {
		const f = useFakeRex();
		renameRexChild("Do not change manual parent title");
		assert.deepEqual(mutations(f.calls()), []);
		process.env.PI_SUBAGENT_NAME = "test-child";
		process.env.PI_SUBAGENT_SURFACE = REX_PARENT;
		process.env.PI_SUBAGENT_INITIAL_TITLE = "[worker] Initial task";
		f.setState({ label: "[s] [worker] Initial task" });
		renameRexChild("Child task");
		assert.deepEqual(mutations(f.calls()), [["--autostart=false", "block", "rename", "-s", REX_SESSION,
			"--", REX_PARENT, "[s] [worker] Child task"]]);
		f.setState({ label: "[o] [worker] Child task" });
		renameRexChild("Next task");
		assert.equal(mutations(f.calls()).at(-1)?.at(-1), "[o] [worker] Next task");
		f.setState({ label: "[o] My manual title" });
		renameRexChild("Overwrite manual title");
		assert.equal(mutations(f.calls()).length, 2);
	});

	it("uses native exit status and preserves completion sidecar semantics", async () => {
		const f = useFakeRex();
		for (const exitCode of [0, 42]) {
			f.setState({ lastExit: { [REX_CHILD]: { exit_code: exitCode } } });
			assert.equal(await waitForRexExit(REX_CHILD, new AbortController().signal), exitCode);
		}
		f.setState({});
		const sessionFile = `${f.dir}/session.jsonl`;
		writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "ping", name: "worker", message: "Need decision" }));
		const result = await waitForChildExit(REX_CHILD, new AbortController().signal, { interval: 20, sessionFile });
		assert.equal(result.reason, "ping");
		assert.equal(result.ping?.message, "Need decision");
		assert.ok(!f.calls().some((call) => call.includes("capture")), "native exit wait must not poll terminal output");
	});

	it("uses recorded child ownership after parent disappears without backend discovery", async () => {
		const f = useFakeRex();
		const owned = rexChildTarget({ sessionId: REX_SESSION, blockId: REX_PARENT }, REX_CHILD);
		f.setState({ parentGone: true, lastExit: { [REX_CHILD]: { exit_code: 0 } } });
		delete process.env.REX_SESSION;delete process.env.REX_BLOCK;
		assert.match(readRexScreen(REX_CHILD, owned), /line two/);
		assert.equal((await waitForChildExit(REX_CHILD, new AbortController().signal, { interval: 10, rexTarget: owned })).exitCode, 0);
		closeRexSurface(REX_CHILD, owned);
		assert.throws(() => closeRexSurface(REX_PARENT, owned), /match saved ownership/);
		assert.throws(() => rexChildTarget({ sessionId: REX_SESSION, blockId: REX_PARENT }, REX_PARENT), /ownership/);
		assert.ok(!f.calls().some((args) => args.includes(REX_PARENT)));
	});

	it("focuses only an owned child by full block ID and explicit session, zooming on request", () => {
		const f = useFakeRex();
		const owned = rexChildTarget({ sessionId: REX_SESSION, blockId: REX_PARENT }, REX_CHILD);
		focusRexChild(owned);
		focusRexChild(owned, { zoom: true });
		const focusCalls = () => f.calls().filter((args) => args[1] === "focus" || args[1] === "zoom");
		assert.deepEqual(focusCalls(), [
			["--autostart=false", "focus", REX_CHILD, "-s", REX_SESSION],
			["--autostart=false", "focus", REX_CHILD, "-s", REX_SESSION],
			["--autostart=false", "zoom", "-b", REX_CHILD, "--on", "-s", REX_SESSION],
		]);

		const otherSession = "session:99999999-9999-4999-8999-999999999999";
		assert.throws(() => focusRexChild({ ...owned, sessionId: otherSession }), /another Rex session/);
		assert.throws(() => focusRexChild({ sessionId: REX_SESSION, blockId: REX_PARENT, parentBlockId: REX_CHILD }), /caller's own block/);
		assert.throws(() => focusRexChild({ ...owned, blockId: "logs" }), /ownership/);
		f.updateState(() => ({ closedBlocks: [REX_CHILD] }));
		assert.throws(() => focusRexChild(owned), RexPaneGoneError);
		assert.equal(focusCalls().length, 4, "refused targets never reach rex focus");

		// Focus moves only the client's view; the next child still splits the caller's own block.
		createRexCommandSurface("next", ["pi"], "/tmp", { policy: "right" });
		const split = f.calls().find((args) => args[1] === "split");
		assert.equal(split?.[split.indexOf("-b") + 1], REX_PARENT);
	});
});
