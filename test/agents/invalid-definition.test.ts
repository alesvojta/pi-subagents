import {
	afterEach,
	assert,
	createTestDir,
	describe,
	getEffectiveAgentDefinitionsForTest,
	it,
	join,
	loadAgentDefaults,
	mkdirSync,
	resetSubagentStateForTest,
	subagentsExtension,
	writeFileSync,
} from "../support/index.ts";

const BROKEN_FIELD = "on-timeout: sometimes";

/** A global agents dir and a project dir, each holding the given `file -> frontmatter` agents. */
function writeAgents(setup: { global?: Record<string, string>; project?: Record<string, string> }) {
	const dir = createTestDir();
	const configDir = join(dir, "agent-root");
	const projectDir = join(dir, "project");
	for (const [root, agents] of [
		[join(configDir, "agents"), setup.global ?? {}],
		[join(projectDir, ".pi", "agents"), setup.project ?? {}],
	] as const) {
		mkdirSync(root, { recursive: true });
		for (const [file, frontmatter] of Object.entries(agents)) {
			writeFileSync(join(root, `${file}.md`), `---\n${frontmatter}\n---\n\nBody of ${file}.`);
		}
	}
	process.env.PI_CODING_AGENT_DIR = configDir;
	return { configDir, projectDir };
}

/** Load the extension in `cwd` and start a session; returns the registered tools and the UI notices. */
function startExtension(cwd: string): { tools: string[]; notices: Array<{ message: string; level: string }> } {
	const tools: string[] = [];
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const prevCwd = process.cwd();
	process.chdir(cwd);
	try {
		subagentsExtension({
			on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
				handlers.set(event, [...(handlers.get(event) ?? []), handler]);
			},
			registerTool(tool: { name: string }) {
				tools.push(tool.name);
			},
			registerCommand() {},
			registerShortcut() {},
			registerMessageRenderer() {},
			sendMessage() {},
			appendEntry() {},
		} as never);
	} finally {
		process.chdir(prevCwd);
	}
	const notices: Array<{ message: string; level: string }> = [];
	const ctx = {
		cwd,
		hasUI: true,
		ui: { setWidget() {}, notify: (message: string, level: string) => notices.push({ message, level }) },
		sessionManager: { getHeader: () => ({ id: "parent", type: "session", timestamp: "", cwd }) },
	};
	for (const handler of handlers.get("session_start") ?? []) {
		handler({ type: "session_start", reason: "startup" }, ctx);
	}
	return { tools, notices };
}

describe("invalid agent definitions", () => {
	afterEach(() => resetSubagentStateForTest());

	it("skips an invalid definition and keeps the valid agents beside it", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.\nmode: background", broken: `name: broken\n${BROKEN_FIELD}` },
		});

		assert.deepEqual(
			getEffectiveAgentDefinitionsForTest(projectDir).map((agent) => agent.name),
			["good"],
		);
		assert.equal(loadAgentDefaults("good", undefined, projectDir)?.mode, "background");
	});

	it("fails a load of the invalid agent itself with its definition error", () => {
		const { projectDir } = writeAgents({ project: { broken: `name: broken\n${BROKEN_FIELD}` } });

		assert.throws(
			() => loadAgentDefaults("broken", undefined, projectDir),
			/on-timeout must be "report" or "block-resume" \(got "sometimes"\) in .*broken\.md/,
		);
	});

	it("never lets a global agent stand in for an invalid project agent of the same name", () => {
		const { projectDir } = writeAgents({
			global: { worker: "name: worker\ndescription: Global worker." },
			project: { worker: `name: worker\n${BROKEN_FIELD}` },
		});

		assert.deepEqual(getEffectiveAgentDefinitionsForTest(projectDir), []);
		assert.throws(() => loadAgentDefaults("worker", undefined, projectDir), /on-timeout must be/);
	});

	it("loads the extension beside an invalid agent and warns at startup which file was skipped and why", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", broken: `name: broken\n${BROKEN_FIELD}` },
		});

		const { tools, notices } = startExtension(projectDir);

		assert.ok(tools.includes("subagent"), `the valid agent keeps the subagent tools: ${tools.join(", ")}`);
		const warnings = notices.filter((notice) => notice.level === "warning");
		assert.equal(warnings.length, 1, JSON.stringify(notices));
		assert.match(warnings[0].message, /broken\.md/);
		assert.match(warnings[0].message, /on-timeout must be "report" or "block-resume"/);
	});

	it("warns at startup even when no valid agent is left, without registering subagent tools", () => {
		const { projectDir } = writeAgents({ project: { broken: `name: broken\n${BROKEN_FIELD}` } });

		const { tools, notices } = startExtension(projectDir);

		assert.equal(tools.includes("subagent"), false);
		assert.equal(notices.filter((notice) => notice.level === "warning").length, 1, JSON.stringify(notices));
	});

	it("does not warn when every agent definition is valid", () => {
		const { projectDir } = writeAgents({ project: { good: "name: good\ndescription: Good agent." } });

		const { notices } = startExtension(projectDir);

		assert.deepEqual(notices.filter((notice) => notice.level === "warning"), []);
	});
});
