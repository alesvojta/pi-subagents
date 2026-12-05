import { MuxRuntimeProbe } from "../../src/mux/runtime-probe.ts";
import { assert, describe, it } from "../support/index.ts";

describe("mux runtime probe", () => {
	it("caches command availability per PATH and re-probes after PATH changes", () => {
		let path = "/first";
		const calls: Array<{ command: string; path: string }> = [];
		const probe = new MuxRuntimeProbe({
			getPath: () => path,
			commandExists: (command) => {
				calls.push({ command, path });
				return path === "/second";
			},
		});

		assert.equal(probe.hasCommand("rex"), false);
		assert.equal(probe.hasCommand("rex"), false);
		path = "/second";
		assert.equal(probe.hasCommand("rex"), true);
		assert.equal(probe.hasCommand("rex"), true);

		assert.deepEqual(calls, [
			{ command: "rex", path: "/first" },
			{ command: "rex", path: "/second" },
		]);
	});
});
