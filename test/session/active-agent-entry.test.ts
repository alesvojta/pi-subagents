import { assert, describe, it } from "../support/index.ts";
import { ACTIVE_AGENT_ENTRY, recordActiveAgent } from "../../src/session/active-agent-entry.ts";

type Entry = { type: string; customType?: string; data?: unknown };

function run(env: Record<string, string | undefined>, entries: Entry[] = []) {
	const appended: Array<{ customType: string; data: unknown }> = [];
	recordActiveAgent(
		{ appendEntry: (customType: string, data?: unknown) => void appended.push({ customType, data }) },
		{ getEntries: () => entries },
		env,
	);
	return appended;
}

describe("active agent entry", () => {
	it("names a child session after its agent definition, falling back to the instance name", () => {
		assert.deepEqual(run({ PI_SUBAGENT_AGENT: "reviewer", PI_SUBAGENT_NAME: "review-1" }), [
			{ customType: ACTIVE_AGENT_ENTRY, data: { name: "reviewer" } },
		]);
		assert.deepEqual(run({ PI_SUBAGENT_AGENT: "", PI_SUBAGENT_NAME: "review-1" }), [
			{ customType: ACTIVE_AGENT_ENTRY, data: { name: "review-1" } },
		]);
	});

	it("writes nothing in a root session", () => {
		assert.deepEqual(run({}), []);
	});

	it("does not stack a duplicate on resume, but re-records over a forked parent's name", () => {
		const named = (name: string): Entry => ({ type: "custom", customType: ACTIVE_AGENT_ENTRY, data: { name } });
		assert.deepEqual(run({ PI_SUBAGENT_AGENT: "reviewer" }, [named("reviewer"), { type: "message" }]), []);
		assert.deepEqual(run({ PI_SUBAGENT_AGENT: "reviewer" }, [named("reviewer"), named("planner")]), [
			{ customType: ACTIVE_AGENT_ENTRY, data: { name: "reviewer" } },
		]);
	});
});
