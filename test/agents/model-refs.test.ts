import { assertModelAllowed, buildModelRef, splitModelRef } from "../../src/agents/model-refs.ts";
import { assert, describe, it } from "../support/index.ts";

/**
 * A model ref is `provider/model[:thinking]`, but model ids may contain colons
 * themselves (OpenRouter's `:free`). Only a valid Pi thinking level after the
 * last colon is a thinking suffix; anything else belongs to the model id.
 */
describe("model refs", () => {
	it("splits only valid Pi thinking levels off a model ref", () => {
		assert.deepEqual(splitModelRef("x/y:free"), { model: "x/y:free" });
		assert.deepEqual(splitModelRef("x/y:free:high"), { model: "x/y:free", thinking: "high" });
		assert.deepEqual(splitModelRef("x/y:high"), { model: "x/y", thinking: "high" });
		assert.deepEqual(splitModelRef("x/y:max"), { model: "x/y", thinking: "max" });
		assert.deepEqual(splitModelRef("x/y"), { model: "x/y" });
	});

	it("adds the separate thinking level to a model id that ends in a non-thinking suffix", () => {
		assert.equal(buildModelRef("x/y:free", "low"), "x/y:free:low");
		assert.equal(buildModelRef("x/y:free:high", "low"), "x/y:free:high");
		assert.equal(buildModelRef("x/y:high", "low"), "x/y:high");
		assert.equal(buildModelRef("x/y", "low"), "x/y:low");
	});

	it("matches allowed-models entries whose model id ends in a non-thinking suffix", () => {
		assert.doesNotThrow(() => assertModelAllowed("x/y:free:low", "x/y:free", "a"));
		assert.doesNotThrow(() => assertModelAllowed("x/y:free", "x/y:free", "a"));
		assert.doesNotThrow(() => assertModelAllowed("x/y:free:low", "x/y:free:low", "a"));
		assert.throws(() => assertModelAllowed("x/y:free:high", "x/y:free:low", "a"), /not allowed/);
		assert.throws(() => assertModelAllowed("x/y:low", "x/y:free", "a"), /not allowed/);
		assert.throws(() => assertModelAllowed("x/y:free:low", "x/y", "a"), /not allowed/);
	});
});
