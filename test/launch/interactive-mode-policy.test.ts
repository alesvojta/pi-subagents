import { shouldUseBackgroundLaunch } from "../../src/launch/policy.ts";
import { assert, describe, it, createTestDir } from "../support/index.ts";
import { useFakeRex } from "../support/rex.ts";

const outsideRex = /Interactive child "worker" needs Pi running inside Rex\. Start Pi in a Rex block, or set "mode: background" for this agent\./;

function noRex() {
	delete process.env.REX_SESSION;
	delete process.env.REX_BLOCK;
	process.env.PATH = createTestDir();
}

describe("launch mode selection", () => {
	it("fails an interactive child outside Rex, for explicit and default mode", () => {
		noRex();
		assert.throws(() => shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "interactive" }, true), outsideRex);
		assert.throws(() => shouldUseBackgroundLaunch({ agent: "worker" }, {}, true), outsideRex);
		assert.throws(() => shouldUseBackgroundLaunch({ agent: "worker" }, null, true), outsideRex);
		assert.throws(() => shouldUseBackgroundLaunch({ agent: "worker", background: false }, { mode: "background" }, true), outsideRex);
	});

	it("runs background children outside Rex", () => {
		noRex();
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "background" }, true), true);
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker", background: true }, { mode: "interactive" }, true), true);
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "interactive", llmAsVerifier: true }, true), true);
	});

	it("runs every child in the background without a UI", () => {
		noRex();
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "interactive" }, false), true);
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, {}, false), true);
	});

	it("treats partial, stale, or unreachable Rex context as outside Rex", () => {
		for (const setup of [
			() => { noRex(); process.env.REX_BLOCK = "partial"; },
			() => { useFakeRex().setState({ lookupFail: true }); },
			() => { useFakeRex(); process.env.REX_BLOCK = "focused"; },
			() => { useFakeRex(); process.env.PATH = createTestDir(); },
		]) {
			setup();
			assert.throws(() => shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "interactive" }, true), outsideRex);
		}
	});

	it("keeps interactive children interactive in Rex", () => {
		useFakeRex();
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, { mode: "interactive" }, true), false);
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker" }, {}, true), false);
		assert.equal(shouldUseBackgroundLaunch({ agent: "worker", background: false }, { mode: "background" }, true), false);
	});
});
