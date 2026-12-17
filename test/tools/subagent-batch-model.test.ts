import {
	registerSubagentCoreTools,
	type SubagentToolRuntime,
} from "../../src/tools/subagent-tools.ts";
import type {
	RunningSubagent,
	SubagentParamsInput,
	SubagentResult,
} from "../../src/types.ts";
import {
	afterEach,
	assert,
	describe,
	it,
	resetSubagentStateForTest,
} from "../support/index.ts";

/**
 * A model or thinking level set next to `children` is the user's choice for
 * the whole batch. It used to be dropped silently, so the children ran on the
 * agent default while the parent believed the override had been applied.
 */

function makeRunning(id: string): RunningSubagent {
	return {
		id,
		name: id,
		task: "Task",
		title: "Task",
		agent: "worker",
		mode: "background",
		executionState: "running",
		deliveryState: "unawaited",
		parentClosePolicy: "terminate",
		async: true,
		startTime: Date.now(),
		sessionFile: `/tmp/${id}.jsonl`,
	};
}

interface RegisteredTool {
	name: string;
	execute(
		id: string,
		params: unknown,
		signal: unknown,
		onUpdate: unknown,
		ctx: unknown,
	): Promise<unknown>;
}

function registerToolRecordingLaunches(
	launched: SubagentParamsInput[],
): RegisteredTool {
	const tools = new Map<string, RegisteredTool>();
	const record = async (params: SubagentParamsInput) => {
		launched.push(params);
		return makeRunning(params.name);
	};
	const runtime: SubagentToolRuntime = {
		loadAgentDefaults: () => ({ spawning: true }),
		resolveEffectiveSessionMode: () => "lineage-only",
		resolveTaskSessionMode: () => "lineage-only",
		launchBackgroundSubagent: record,
		launchSubagent: record,
		watchBackgroundSubagent: async () => new Promise<SubagentResult>(() => {}),
		watchSubagent: async () => new Promise<SubagentResult>(() => {}),
		getWatcherSignal: (_running, controller) => controller.signal,
		wireSubagentSteerBack: () => {},
		startWidgetRefresh: () => {},
		getLaunchedSubagentResult: async () => ({
			content: [{ type: "text", text: "started" }],
			details: {},
		}),
		stopRunningSubagent: async () => {},
	};
	registerSubagentCoreTools(
		{
			registerTool(definition: RegisteredTool) {
				tools.set(definition.name, definition);
				return definition;
			},
			getThinkingLevel: () => "low",
		} as unknown as Parameters<typeof registerSubagentCoreTools>[0],
		() => true,
		runtime,
	);
	return tools.get("subagent") as RegisteredTool;
}

const toolContext = {
	hasUI: false,
	cwd: process.cwd(),
	sessionManager: {
		getSessionFile: () => "/tmp/parent.jsonl",
		getSessionId: () => "parent",
	},
};

const child = (name: string, extra: Partial<SubagentParamsInput> = {}) => ({
	name,
	task: `Task for ${name}`,
	title: `Title for ${name}`,
	agent: "worker",
	...extra,
});

describe("subagent batch model override", () => {
	afterEach(() => resetSubagentStateForTest());

	it("applies a batch-level model and thinking to children without their own", async () => {
		const launched: SubagentParamsInput[] = [];
		const tool = registerToolRecordingLaunches(launched);

		await tool.execute(
			"call-1",
			{
				model: "openrouter/nvidia/nemotron-3.5-super-vl",
				thinking: "low",
				children: [child("worker-a"), child("worker-b")],
			},
			undefined,
			undefined,
			toolContext,
		);

		assert.deepEqual(
			launched.map((params) => [params.name, params.model, params.thinking]),
			[
				["worker-a", "openrouter/nvidia/nemotron-3.5-super-vl", "low"],
				["worker-b", "openrouter/nvidia/nemotron-3.5-super-vl", "low"],
			],
		);
	});

	it("keeps a child's own model and thinking over the batch-level values", async () => {
		const launched: SubagentParamsInput[] = [];
		const tool = registerToolRecordingLaunches(launched);

		await tool.execute(
			"call-2",
			{
				model: "provider/batch-model",
				thinking: "low",
				children: [
					child("worker-a", { model: "provider/own-model", thinking: "high" }),
					child("worker-b"),
				],
			},
			undefined,
			undefined,
			toolContext,
		);

		assert.deepEqual(
			launched.map((params) => [params.name, params.model, params.thinking]),
			[
				["worker-a", "provider/own-model", "high"],
				["worker-b", "provider/batch-model", "low"],
			],
		);
	});

	it("leaves children on their agent default when no model is named", async () => {
		const launched: SubagentParamsInput[] = [];
		const tool = registerToolRecordingLaunches(launched);

		await tool.execute(
			"call-3",
			{ children: [child("worker-a")] },
			undefined,
			undefined,
			toolContext,
		);

		assert.equal(launched[0]?.model, undefined);
		assert.equal(launched[0]?.thinking, undefined);
	});
});
