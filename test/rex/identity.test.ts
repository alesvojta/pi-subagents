import { createRexCommandSurface } from "../../src/rex/blocks.ts";
import { isInsideRex, REX_SETUP_HINT, requireInsideRex, rexCaller } from "../../src/rex/identity.ts";
import { assert, describe, it } from "../support/index.ts";
import { REX_PARENT, REX_SESSION, useFakeRex } from "../support/rex.ts";

const mutations = (calls: string[][]) => calls.filter((args) => !args.includes("inspect") && !args.includes("capture") && !args.includes("events") &&
	!(args.includes("call") && (args.includes("size") || args.includes("process"))));

describe("Rex identity", () => {
	it("points the setup hint at Rex", () => {
		assert.match(REX_SETUP_HINT, /Rex terminal/);
	});

	it("selects Rex with only Rex caller markers", () => {
		useFakeRex();
		assert.equal(isInsideRex(), true);
	});

	it("reports outside Rex when the rex CLI is missing", () => {
		useFakeRex();
		process.env.PATH = "/nonexistent";
		assert.equal(isInsideRex(), false);
		assert.throws(() => requireInsideRex(), /Pi is not running inside Rex/);
	});

	it("resolves the caller's session from REX_BLOCK and still honors a matching explicit REX_SESSION", () => {
		useFakeRex();
		assert.equal(process.env.REX_SESSION, undefined);
		assert.deepEqual(rexCaller(), { sessionId: REX_SESSION, blockId: REX_PARENT });
		process.env.REX_SESSION = REX_SESSION;
		assert.deepEqual(rexCaller(), { sessionId: REX_SESSION, blockId: REX_PARENT });
		assert.equal(isInsideRex(), true);
	});

	it("fails closed for incomplete, invalid and absent contexts", () => {
		for (const changes of [
			{ REX_BLOCK: undefined }, { REX_BLOCK: "focused" },
			{ REX_SESSION: "work" }, { REX_SESSION: "session:55555555-5555-4555-8555-555555555555" },
			{ REX_SESSION: undefined, REX_BLOCK: undefined },
		]) {
			const f = useFakeRex();
			for (const [key, value] of Object.entries(changes)) {
				if (value === undefined) delete process.env[key]; else process.env[key] = value;
			}
			assert.equal(isInsideRex(), false, JSON.stringify(changes));
			assert.throws(() => requireInsideRex(), /No backend fallback/);
			assert.deepEqual(mutations(f.calls()), []);
		}
	});

	it("refuses stale, malformed, or wrong-owner caller lookup without mutation", () => {
		for (const state of [{ lookupFail: true }, { malformed: true }, { wrongBlock: true }, { wrongSession: true }]) {
			const f = useFakeRex();f.setState(state);
			assert.equal(isInsideRex(), false);
			assert.throws(() => createRexCommandSurface("Child", ["pi"], "/project"));
			assert.deepEqual(mutations(f.calls()), []);
		}
	});

});
