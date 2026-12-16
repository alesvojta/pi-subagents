import { getAgentListEntries, getAgentListSignature, renderAgentListReminder } from "../../src/agents/agent-list.ts";
import type { getEffectiveAgentDefinitions } from "../../src/agents/definitions.ts";
import { resolveSubagentBlocking } from "../../src/launch/policy.ts";
import { resolveDenyTools } from "../../src/tools/policy.ts";
import { CALLER_PING_TOOL_NAME } from "../../src/tools/tool-names.ts";
import {
	afterEach,
	assert,
	createTestDir,
	describe,
	it,
	join,
	loadAgentDefaults,
	mkdirSync,
	resetSubagentStateForTest,
	writeFileSync,
} from "../support/index.ts";

function writeAgent(frontmatter: string): string {
	const dir = createTestDir();
	const configDir = join(dir, "agent-root");
	mkdirSync(join(configDir, "agents"), { recursive: true });
	writeFileSync(
		join(configDir, "agents", "scribe.md"),
		`---\nname: scribe\ndescription: Writes notes\n${frontmatter}\n---\n\nScribe body.`,
	);
	process.env.PI_CODING_AGENT_DIR = configDir;
	return dir;
}

function loadDefinition(frontmatter: string) {
	writeAgent(frontmatter);
	return loadAgentDefaults("scribe");
}

function resolveSessionMode(agent: ReturnType<typeof getEffectiveAgentDefinitions>[number]) {
	return agent.sessionMode ?? "lineage-only";
}

describe("launch agent field", () => {
	afterEach(() => resetSubagentStateForTest());

	it("reads each launch kind and leaves it unset when the agent omits it", () => {
		assert.equal(loadDefinition("mode: background")?.launch, undefined);
		assert.equal(loadDefinition("mode: background\nlaunch: blocking")?.launch, "blocking");
		assert.equal(loadDefinition("mode: background\nlaunch: async")?.launch, "async");
		assert.equal(loadDefinition("mode: background\nlaunch: one-way")?.launch, "one-way");
	});

	it("rejects any other value", () => {
		for (const bad of ["yes", "true", "", "detached", "One-Way", "fire-and-forget"]) {
			assert.throws(() => loadDefinition(`mode: background\nlaunch: ${bad}`), /launch must be "blocking", "async", or "one-way"/);
		}
	});

	it("rejects the keys it replaced and names the new key", () => {
		for (const value of ["true", "false"]) {
			assert.throws(() => loadDefinition(`async: ${value}`), /async was replaced by launch \(blocking, async, or one-way\)/);
			assert.throws(() => loadDefinition(`mode: background\ndetached: ${value}`), /detached was replaced by launch: one-way/);
		}
	});

	it("accepts an interactive one-way child only when it closes itself", () => {
		assert.equal(loadDefinition("mode: interactive\nauto-exit: true\nlaunch: one-way")?.launch, "one-way");
		assert.throws(() => loadDefinition("launch: one-way"), /launch: one-way needs mode: background or auto-exit: true/);
		assert.throws(
			() => loadDefinition("mode: interactive\nauto-exit: false\nlaunch: one-way"),
			/launch: one-way needs mode: background or auto-exit: true/,
		);
	});

	it("rejects a one-way verified fan-out, which exists to hand a result back", () => {
		assert.throws(
			() => loadDefinition("mode: background\nllm-as-a-verifier: true\nllm-as-a-verifier-model: a/b\nlaunch: one-way"),
			/launch: one-way cannot be combined with llm-as-a-verifier/,
		);
	});

	it("makes only launch: blocking a blocking launch", () => {
		assert.equal(resolveSubagentBlocking({}, loadDefinition("mode: background\nlaunch: blocking")), true);
		assert.equal(resolveSubagentBlocking({}, loadDefinition("mode: background\nlaunch: async")), false);
		assert.equal(resolveSubagentBlocking({}, loadDefinition("mode: background\nlaunch: one-way")), false);
	});

	it("removes caller_ping from a one-way child, because nobody reads the question", () => {
		const defs = loadDefinition("mode: background\nlaunch: one-way");
		assert.ok(resolveDenyTools(defs).has(CALLER_PING_TOOL_NAME));
		const asyncDefs = loadDefinition("mode: background");
		assert.equal(resolveDenyTools(asyncDefs).has(CALLER_PING_TOOL_NAME), false);
	});

	it("shows tool_return: none for a one-way agent in the roster and explains it", () => {
		const dir = writeAgent("mode: background\nlaunch: one-way");
		const entries = getAgentListEntries(dir, resolveSessionMode, { parentAgent: null, parentSpawnable: true });
		for (const awaitAllLaunches of [false, true]) {
			const text = renderAgentListReminder(entries, { awaitAllLaunches });
			assert.match(text, /- `scribe`: Writes notes\n {2}tool_return: none/);
			assert.match(text, /tool_return=none means the helper's result never reaches this chat/);
		}
	});

	it("leaves the roster rule out when no agent is one-way", () => {
		const dir = writeAgent("mode: background");
		const entries = getAgentListEntries(dir, resolveSessionMode, { parentAgent: null, parentSpawnable: true });
		assert.doesNotMatch(renderAgentListReminder(entries), /tool_return=none/);
	});

	it("changes the roster signature when the launch kind changes", () => {
		const signatures = ["", "launch: blocking", "launch: one-way"].map((line) =>
			getAgentListSignature(getAgentListEntries(writeAgent(`mode: background\n${line}`), resolveSessionMode)),
		);
		assert.equal(new Set(signatures).size, 3);
	});
});
