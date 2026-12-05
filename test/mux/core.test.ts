import { assert, describe, it, muxSetupHint } from "../support/index.ts";

describe("mux core", () => {
	it("points the setup hint at Rex", () => {
		assert.match(muxSetupHint(), /Rex terminal/);
	});
});
