import { assert, describe, exitStatusVar, isFishShell, it, muxSetupHint, shellEscape } from "../support/index.ts";

describe("mux core", () => {
	describe("shellEscape", () => {
		it("wraps in single quotes", () => {
			assert.equal(shellEscape("hello"), "'hello'");
		});

		it("escapes single quotes", () => {
			assert.equal(shellEscape("it's"), "'it'\\''s'");
		});

		it("handles empty string", () => {
			assert.equal(shellEscape(""), "''");
		});

		it("handles special characters", () => {
			const input = 'echo "hello $world" && rm -rf /';
			const escaped = shellEscape(input);
			assert.ok(escaped.startsWith("'"));
			assert.ok(escaped.endsWith("'"));
			assert.ok(escaped.includes("$world"));
		});
	});

	it("detects fish shell and the correct exit status variable", () => {
		process.env.SHELL = "/usr/bin/fish";
		assert.equal(isFishShell(), true);
		assert.equal(exitStatusVar(), "$status");

		process.env.SHELL = "/bin/zsh";
		assert.equal(isFishShell(), false);
		assert.equal(exitStatusVar(), "$?");
	});

	it("points the setup hint at Rex", () => {
		assert.match(muxSetupHint(), /Rex terminal/);
	});
});
