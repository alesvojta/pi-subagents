import { launchBackgroundSubagent } from "../../src/launch/background.ts";
import {
	assert,
	createTestDir,
	describe,
	existsSync,
	it,
	join,
	mkdirSync,
	readFileSync,
	resetSubagentStateForTest,
	SESSION_HEADER,
	writeExecutable,
	writeFileSync,
} from "../support/index.ts";

async function readEventually(path: string): Promise<string> {
	for (let attempt = 0; attempt < 500; attempt++) {
		if (existsSync(path)) {
			const text = readFileSync(path, "utf8");
			if (text.trim()) return text;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`Timed out waiting for ${path}`);
}

async function launchAgent(frontmatter: string) {
	const source = createTestDir();
	process.env.PI_ARTIFACT_PROJECT_ROOT = join(source, "artifacts");
	mkdirSync(join(source, ".pi", "agents"), { recursive: true });
	writeFileSync(
		join(source, ".pi", "agents", "scribe.md"),
		["---", "name: scribe", "mode: background", frontmatter, "---", "You write notes."].join("\n"),
	);
	const parentSession = join(source, "parent.jsonl");
	writeFileSync(parentSession, `${JSON.stringify(SESSION_HEADER)}\n`);
	const argvLog = join(source, "argv.log");
	const fakeBin = writeExecutable(
		createTestDir(),
		"fake-pi",
		["#!/bin/sh", `printf '%s\\n' "$*" > '${argvLog}.tmp'`, `mv '${argvLog}.tmp' '${argvLog}'`].join("\n"),
	);
	process.env.PI_SUBAGENT_PI_COMMAND = fakeBin;
	const running = await launchBackgroundSubagent(
		{ name: "notes-scribe", title: "Session notes", task: "Write notes", agent: "scribe" },
		{
			cwd: source,
			sessionManager: {
				getSessionFile: () => parentSession,
				getSessionId: () => "parent-session-id",
				getLeafId: () => null,
			},
		},
		{ getContextWindow: () => undefined },
	);
	return { running, argv: await readEventually(argvLog) };
}

describe("one-way background launch", () => {
	it("marks the child and its launch metadata one-way and drops caller_ping", async () => {
		try {
			const { running, argv } = await launchAgent("launch: one-way");
			assert.equal(running.launch, "one-way");
			assert.equal(running.launchMetadata?.launch, "one-way");
			assert.match(argv, /--exclude-tools \S*caller_ping/);
		} finally {
			resetSubagentStateForTest();
		}
	});

	it("leaves an async child async and keeps caller_ping", async () => {
		try {
			const { running, argv } = await launchAgent("launch: async");
			assert.equal(running.launch, "async");
			assert.equal(running.launchMetadata?.launch, "async");
			assert.doesNotMatch(argv, /caller_ping/);
		} finally {
			resetSubagentStateForTest();
		}
	});
});
