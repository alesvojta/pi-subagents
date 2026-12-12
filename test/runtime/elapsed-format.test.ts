import { formatElapsed, formatLiveElapsed, formatLiveElapsedSince } from "../../src/runtime/elapsed-format.ts";
import { assert, describe, it } from "../support/index.ts";

describe("elapsed formatting", () => {
	it("formats static elapsed values as whole seconds, then minutes and seconds", () => {
		assert.equal(formatElapsed(0), "0s");
		assert.equal(formatElapsed(7), "7s");
		assert.equal(formatElapsed(7.4), "7s");
		assert.equal(formatElapsed(59.6), "1m 0s");
		assert.equal(formatElapsed(65), "1m 5s");
		assert.equal(formatElapsed(3725), "62m 5s");
	});

	it("formats live elapsed values with tenths under a minute, then minutes and seconds", () => {
		assert.equal(formatLiveElapsed(0), "0.0s");
		assert.equal(formatLiveElapsed(7.46), "7.4s");
		assert.equal(formatLiveElapsed(59.96), "59.9s");
		assert.equal(formatLiveElapsed(60), "1m 0s");
		assert.equal(formatLiveElapsed(61.5), "1m 1s");
	});

	it("formats live elapsed time from a start timestamp", () => {
		assert.equal(formatLiveElapsedSince(1_000, 2_500), "1.5s");
		assert.equal(formatLiveElapsedSince(0, 125_000), "2m 5s");
	});
});
