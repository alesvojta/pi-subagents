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

/**
 * Load the extension in `cwd` and start a session; returns the registered tools, the UI notices,
 * and helpers to restart the session and read the roster the next turn would carry.
 */
function startExtension(
	cwd: string,
	options: { hasUI?: boolean } = {},
): {
	tools: string[];
	notices: Array<{ message: string; level: string }>;
	startSession: (reason: string) => void;
	nextRoster: () => string | undefined;
} {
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
		hasUI: options.hasUI ?? true,
		ui: { setWidget() {}, notify: (message: string, level: string) => notices.push({ message, level }) },
		sessionManager: { getHeader: () => ({ id: "parent", type: "session", timestamp: "", cwd }) },
	};
	const startSession = (reason: string) => {
		for (const handler of handlers.get("session_start") ?? []) {
			handler({ type: "session_start", reason }, ctx);
		}
	};
	const nextRoster = () => {
		for (const handler of handlers.get("before_agent_start") ?? []) {
			const result = handler({ type: "before_agent_start", prompt: "", systemPrompt: "" }, ctx) as
				| { message?: { customType?: string; content?: string } }
				| undefined;
			if (result?.message?.customType === "subagent_roster") return result.message.content;
		}
		return undefined;
	};
	startSession("startup");
	return { tools, notices, startSession, nextRoster };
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

/** Run `fn` with process.stderr.write captured; returns what was written. */
function captureStderr(fn: () => void): string {
	const chunks: string[] = [];
	const original = process.stderr.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		chunks.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	try {
		fn();
	} finally {
		process.stderr.write = original;
	}
	return chunks.join("");
}

describe("invalid-agent warning without a UI", () => {
	afterEach(() => resetSubagentStateForTest());

	it("writes the warning to stderr once, ending in a newline, instead of a UI notice", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", broken: `name: broken\n${BROKEN_FIELD}` },
		});

		let notices: Array<{ message: string; level: string }> = [];
		const stderr = captureStderr(() => {
			notices = startExtension(projectDir, { hasUI: false }).notices;
		});

		assert.match(stderr, /^\[pi-subagents\] Skipped 1 invalid agent definition;/);
		assert.match(stderr, /- broken: on-timeout must be .* in .*broken\.md\.\n$/);
		assert.equal(stderr.match(/Skipped/g)?.length, 1, stderr);
		assert.deepEqual(notices, []);
	});

	it("writes nothing to stderr when every agent definition is valid", () => {
		const { projectDir } = writeAgents({ project: { good: "name: good\ndescription: Good agent." } });

		const stderr = captureStderr(() => startExtension(projectDir, { hasUI: false }));

		assert.equal(stderr, "");
	});

	it("keeps a background child's stderr free of the warning, since its parent shows that stderr on failure", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", broken: `name: broken\n${BROKEN_FIELD}` },
		});
		process.env.PI_SUBAGENT_SESSION = join(projectDir, "child.jsonl");
		process.env.PI_SUBAGENT_NAME = "worker";

		const stderr = captureStderr(() => startExtension(projectDir, { hasUI: false }));

		assert.equal(stderr, "");
	});

	it("keeps the UI notice, not stderr, for an interactive child with a UI", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", broken: `name: broken\n${BROKEN_FIELD}` },
		});
		process.env.PI_SUBAGENT_NAME = "worker";

		let notices: Array<{ message: string; level: string }> = [];
		const stderr = captureStderr(() => {
			notices = startExtension(projectDir).notices;
		});

		assert.equal(stderr, "");
		assert.equal(notices.filter((notice) => notice.level === "warning").length, 1, JSON.stringify(notices));
	});
});

describe("invalid agents in the roster", () => {
	afterEach(() => resetSubagentStateForTest());

	it("lists an invalid agent with its error apart from the launchable agents", () => {
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", broken: `name: broken\n${BROKEN_FIELD}` },
		});

		const roster = startExtension(projectDir).nextRoster() ?? "";

		const launchable = roster.slice(roster.indexOf("<subagent-roster>"), roster.indexOf("</subagent-roster>"));
		assert.match(launchable, /`good`: Good agent\./);
		assert.doesNotMatch(launchable, /broken/);
		const invalid = roster.slice(roster.indexOf("<invalid-agents>"), roster.indexOf("</invalid-agents>"));
		assert.match(invalid, /`broken`: on-timeout must be "report" or "block-resume" \(got "sometimes"\) in .*broken\.md/);
		assert.match(roster, /names an agent listed in <invalid-agents>, say its definition is invalid/);
	});

	it("renders no invalid-agents section when every definition is valid", () => {
		const { projectDir } = writeAgents({ project: { good: "name: good\ndescription: Good agent." } });

		const roster = startExtension(projectDir).nextRoster() ?? "";

		assert.match(roster, /`good`: Good agent\./);
		assert.doesNotMatch(roster, /invalid-agents/);
	});

	it("refreshes the roster on reload when a file turns invalid and again when it is fixed", () => {
		// `helper` has no description, so it is never launchable: only the invalid section changes.
		const { projectDir } = writeAgents({
			project: { good: "name: good\ndescription: Good agent.", helper: "name: helper" },
		});
		const helperFile = join(projectDir, ".pi", "agents", "helper.md");
		const session = startExtension(projectDir);
		assert.ok(session.nextRoster());

		writeFileSync(helperFile, `---\nname: helper\n${BROKEN_FIELD}\n---\n\nBody.`);
		session.startSession("reload");
		assert.match(session.nextRoster() ?? "", /`helper`: on-timeout must be/);

		writeFileSync(helperFile, "---\nname: helper\n---\n\nBody.");
		session.startSession("reload");
		const fixed = session.nextRoster();
		assert.ok(fixed, "a fixed file refreshes the roster");
		assert.doesNotMatch(fixed, /invalid-agents/);
	});

	it("keeps invalid agents out of a child's roster, since their visible-to cannot be read", () => {
		const { projectDir } = writeAgents({
			project: {
				good: "name: good\ndescription: Good agent.\nvisible-to: all",
				broken: `name: broken\n${BROKEN_FIELD}`,
			},
		});
		process.env.PI_SUBAGENT_AGENT = "planner";

		const roster = startExtension(projectDir).nextRoster() ?? "";

		assert.match(roster, /`good`: Good agent\./);
		assert.doesNotMatch(roster, /broken|invalid-agents/);
	});

	it("sends the invalid agents even when no valid agent has a description to list", () => {
		const { projectDir } = writeAgents({
			project: { helper: "name: helper", broken: `name: broken\n${BROKEN_FIELD}` },
		});

		const roster = startExtension(projectDir).nextRoster() ?? "";

		assert.match(roster, /No agents are spawnable in this session\./);
		assert.match(roster, /`broken`: on-timeout must be/);
	});
});
