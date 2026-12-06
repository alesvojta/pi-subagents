import { readdirSync } from "node:fs";
import { openChildBlock } from "../../src/launch/child-block.ts";
import {
	assert,
	createTestDir,
	describe,
	existsSync,
	it,
	readFileSync,
} from "../support/index.ts";
import {
	lastRexLaunch,
	ownedChild,
	REX_PARENT,
	REX_SESSION,
	useFakeRex,
} from "../support/rex.ts";

const OTHER_SESSION = "session:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const blockCreations = (calls: string[][]) =>
	calls.filter((call) => call[1] === "split" || call[1] === "window");

function capsuleRoot(): string {
	const root = process.env.PI_SUBAGENT_ENV_CAPSULE_DIR;
	assert.ok(root, "the test suite redirects capsules to a private root");
	return root;
}

function input(cwd: string) {
	return {
		title: "Child block test",
		piArgs: ["--session", "/tmp/child.jsonl"],
		cwd,
		env: { PI_SUBAGENT_NAME: "child" },
		placement: { policy: "right" as const },
	};
}

describe("openChildBlock", () => {
	it("opens a block the parent owns and leaves its capsule for the runner", () => {
		const f = useFakeRex();
		const cwd = createTestDir();
		const opened = openChildBlock(input(cwd));
		try {
			assert.deepEqual(opened.block, ownedChild());
			assert.equal(lastRexLaunch(f.calls()).capsulePath, opened.capsulePath);
			assert.equal(existsSync(opened.capsulePath), true);
			const capsule = JSON.parse(readFileSync(opened.capsulePath, "utf8"));
			assert.deepEqual(capsule.parentBlock, {
				sessionId: REX_SESSION,
				blockId: REX_PARENT,
			});
			assert.equal(capsule.cwd, cwd);
			assert.equal(capsule.overrides.PI_SUBAGENT_NAME, "child");
			assert.equal(
				capsule.overrides.PI_SUBAGENT_INITIAL_TITLE,
				"Child block test",
			);
		} finally {
			opened.disposeCapsule();
		}
		assert.equal(existsSync(opened.capsulePath), false);
	});

	it("deletes the capsule when Rex cannot open the block", () => {
		const f = useFakeRex();
		f.setState({ splitFail: true });
		const root = capsuleRoot();
		const before = new Set(readdirSync(root));
		assert.throws(
			() => openChildBlock(input(createTestDir())),
			/Command failed|rex/i,
		);
		const { capsulePath } = lastRexLaunch(f.calls());
		assert.ok(
			capsulePath,
			"the failed creation must still have received a capsule",
		);
		assert.equal(existsSync(capsulePath), false);
		assert.deepEqual(
			readdirSync(root).filter((name) => !before.has(name)),
			[],
		);
	});

	it("refuses a saved Rex session that is not the parent's before writing a capsule", () => {
		const f = useFakeRex();
		const root = capsuleRoot();
		const before = new Set(readdirSync(root));
		assert.throws(
			() =>
				openChildBlock({
					...input(createTestDir()),
					savedRexSession: {
						sessionId: OTHER_SESSION,
						mismatchError: "Cannot reopen this child here",
					},
				}),
			/^Error: Cannot reopen this child here$/,
		);
		assert.deepEqual(
			readdirSync(root).filter((name) => !before.has(name)),
			[],
		);
		assert.deepEqual(blockCreations(f.calls()), []);
	});

	it("opens normally when the saved Rex session is the parent's", () => {
		useFakeRex();
		const opened = openChildBlock({
			...input(createTestDir()),
			savedRexSession: { sessionId: REX_SESSION, mismatchError: "unused" },
		});
		opened.disposeCapsule();
		assert.deepEqual(opened.block, ownedChild());
	});
});
