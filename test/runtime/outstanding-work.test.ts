import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { outstandingWork } from "../../src/runtime/outstanding-work.ts";
import {
	requestSubagentBatchStop,
	resetSubagentBatchStopRequest,
	runningSubagents,
	resetRuntimeStateForTest,
} from "../../src/runtime/state.ts";
import { getLaunchedSubagentResult, wireSubagentSteerBack } from "../../src/runtime/running-registry.ts";
import type { RunningSubagent, SubagentResult } from "../../src/types.ts";

function child(id: string): RunningSubagent {
	return { id, name: id, task: "test", mode: "background", executionState: "running",
		deliveryState: "detached", parentClosePolicy: "terminate", async: true, sessionFile: "child.jsonl", startTime: Date.now() };
}

async function harness() {
	resetRuntimeStateForTest(() => {});
	const messages: object[] = [];
	const deliveries: Array<{ deliverAs?: string }> = [];
	const counts: number[] = [];
	// SAFETY: Result routing only sends messages through this Pi boundary.
	const pi = { sendMessage: (message: object, options: { deliverAs?: string }) => { messages.push(message); deliveries.push(options); } } as unknown as ExtensionAPI;
	let stopped = false;
	const unsubscribe = outstandingWork.subscribe(() => { counts.push(outstandingWork.count); });
	counts.push(outstandingWork.count);
	return { pi, counts, messages, deliveries,
		// Drive the counter at the same lifecycle boundaries a parent session settles on.
		emit: async (name: "tool_result" | "context" | "agent_settled", event: { messages?: unknown[] } = {}) => {
			if (stopped) return;
			if (name === "context") outstandingWork.consume(event.messages ?? []);
			else if (name === "agent_settled") outstandingWork.settle();
			counts.push(outstandingWork.count);
		},
		stop: async () => { stopped = true; unsubscribe(); outstandingWork.reset(); resetRuntimeStateForTest(() => {}); },
	};
}

for (const outcome of ["completed", "cancelled", "ping", "watcher-error"] as const) {
	test(`${outcome} leaves a second child outstanding and routes the first report without a zero gap`, async () => {
		const h = await harness();
		try {
			const first = child("first");
			const second = child("second");
			runningSubagents.set(first.id, first);
			runningSubagents.set(second.id, second);
			await h.emit("tool_result");
			assert.equal(h.counts.at(-1), 2);
			const result = outcome === "watcher-error" ? Promise.reject(new Error("watcher failed")) : Promise.resolve({
				name: first.name, task: first.task, summary: "report", exitCode: outcome === "cancelled" ? 1 : 0, elapsed: 1,
				...(outcome === "cancelled" ? { error: "cancelled" } : {}),
				...(outcome === "ping" ? { ping: { name: first.name, message: "need help" } } : {}),
			});
			wireSubagentSteerBack(h.pi, first, result, String, () => {});
			await new Promise<void>((resolve) => setImmediate(resolve));
			await h.emit("context", { messages: h.messages.map((m) => ({ ...m, role: "custom" })) });
			await h.emit("agent_settled");
			assert.equal(h.counts.at(-1), 1);
			assert.ok(h.counts.slice(1).every((count) => count > 0));
			assert.equal(h.messages.length, 1);
		} finally { await h.stop(); }
	});
}

test("awaited children and manual-close children count, foreign adopted observations do not", async () => {
	const h = await harness();
	try {
		const sync = { ...child("sync"), blocking: true, async: false, deliveryState: "awaited" as const, allowSteerDelivery: false };
		const manual = { ...child("manual"), mode: "interactive" as const, autoExit: false };
		runningSubagents.set(sync.id, sync);
		runningSubagents.set(manual.id, manual);
		runningSubagents.set("foreign", { ...child("foreign"), verifiedRunCancelDenied: true });
		await h.emit("tool_result");
		assert.equal(h.counts.at(-1), 2);
		wireSubagentSteerBack(h.pi, sync, Promise.resolve({ name: sync.name, task: sync.task, summary: "done", exitCode: 0, elapsed: 1 }), String, () => {});
		await new Promise<void>((resolve) => setImmediate(resolve));
		await h.emit("agent_settled");
		assert.equal(h.counts.at(-1), 1);
		assert.equal(h.messages.length, 0, "synchronous ownership must not gain a steer");
		runningSubagents.clear();
		await h.emit("tool_result");
		assert.equal(h.counts.at(-1), 0);
	} finally { await h.stop(); }
});

test("a report parked for the operator's next prompt releases its lease on the settle that follows", async () => {
	const h = await harness();
	const savedAutoExit = process.env.PI_SUBAGENT_AUTO_EXIT;
	delete process.env.PI_SUBAGENT_AUTO_EXIT;
	try {
		const running = child("parked");
		runningSubagents.set(running.id, running);
		await h.emit("tool_result");
		assert.equal(h.counts.at(-1), 1);
		requestSubagentBatchStop();
		wireSubagentSteerBack(h.pi, running, Promise.resolve({ name: running.name, task: running.task, summary: "done", exitCode: 0, elapsed: 1 }), String, () => {});
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.equal(h.deliveries.at(-1)?.deliverAs, "nextTurn");
		assert.equal(runningSubagents.size, 0);
		await h.emit("agent_settled");
		assert.equal(h.counts.at(-1), 0);
	} finally {
		if (savedAutoExit === undefined) delete process.env.PI_SUBAGENT_AUTO_EXIT;
		else process.env.PI_SUBAGENT_AUTO_EXIT = savedAutoExit;
		await h.stop();
	}
});

test("session stop detaches reporting before registry cleanup or late watcher outcomes", async () => {
	const h = await harness();
	const running = child("late");
	runningSubagents.set(running.id, running);
	await h.emit("tool_result");
	await h.stop();
	const count = h.counts.length;
	running.allowSteerDelivery = false;
	wireSubagentSteerBack(h.pi, running, Promise.resolve({ name: running.name, task: running.task, summary: "done", exitCode: 0, elapsed: 1 }), String, () => {});
	await new Promise<void>((resolve) => setImmediate(resolve));
	await h.emit("agent_settled");
	assert.equal(h.counts.length, count);
	assert.equal(h.messages.length, 0);
});
