import { assert, describe, it } from "../support/index.ts";
import { getBaseSubagentEnvVars, type PreparedSubagentLaunch } from "../../src/launch/prep.ts";
import type { SubagentSessionMode } from "../../src/session/session-files.ts";

const PARENT_ID = "a59df4b1-4683-4e9d-a85e-13d00e2c7e9a";
const PARENT_FILE = "/sessions/--repo--/2026-12-03_parent.jsonl";

function envFor(mode: SubagentSessionMode, prepared: Partial<PreparedSubagentLaunch> = {}): Record<string, string> {
	return getBaseSubagentEnvVars(
		{
			agentDefs: null,
			denySet: new Set<string>(),
			runtimePaths: {},
			sessionFile: PARENT_FILE,
			parentSessionId: PARENT_ID,
			subagentSessionFile: "child.jsonl",
			skillLaunchPlan: { visibilitySpec: "" },
			...prepared,
		} as PreparedSubagentLaunch,
		{ agent: "worker", name: "child", task: "task", title: "Child task" },
		() => mode,
	);
}

describe("parent session env", () => {
	it("names the parent by session id, which permission forwarding keys its inbox by", () => {
		for (const mode of ["lineage-only", "fork"] as const) {
			const env = envFor(mode);
			assert.equal(env.PI_SUBAGENT_PARENT_SESSION, PARENT_ID, mode);
			assert.equal(env.PI_SUBAGENT_PARENT_SESSION_FILE, PARENT_FILE, mode);
		}
	});

	it("still routes a standalone child's permission asks to the parent, without lineage", () => {
		const env = envFor("standalone");
		assert.equal(env.PI_SUBAGENT_PARENT_SESSION, PARENT_ID);
		assert.equal(env.PI_SUBAGENT_PARENT_SESSION_FILE, "");
	});

	it("blanks both values rather than letting a grandparent's inherited values through", () => {
		const env = envFor("lineage-only", { sessionFile: null, parentSessionId: undefined });
		assert.equal(env.PI_SUBAGENT_PARENT_SESSION, "");
		assert.equal(env.PI_SUBAGENT_PARENT_SESSION_FILE, "");
	});
});
