import { outstandingWork } from "./outstanding-work.ts";
import { disposeSubagentLaunchCapsule } from "../launch/env-capsule.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CompletedSubagentResult, RunningSubagent, StartedSubagentToolDetails, SubagentResult } from "../types.ts";
import { deliverCompletedSubagentResult, routeSubagentOutcome } from "./result-router.ts";
import {
	clearSubagentShutdownTimer,
	completedSubagentResults,
	getSubagentBatchStopMetadata,
	isSubagentBatchBlocking,
	requestSubagentBatchStop,
	runningSubagents,
} from "./state.ts";
import { formatOneWayStatus, noticeOneWayWatchError } from "./one-way-notice.ts";
import { claimRexChildDelivery } from "./rex-child-records.ts";
import { releaseSpawnWidthSlot } from "./spawn-width.ts";

export interface RunningRegistryRuntime {
	formatElapsed(elapsed: number): string;
	updateWidget(): void;
	waitForSubagentResult(params: { id: string }, signal?: AbortSignal): Promise<unknown>;
	asSubagentToolResult(result: unknown): any;
}

export function findRunningSubagent(query: string): {
	running?: RunningSubagent;
	error?: string;
} {
	const byId = runningSubagents.get(query);
	if (byId) return { running: byId };

	const exactNameMatches = [...runningSubagents.values()].filter((agent) => agent.name === query);
	if (exactNameMatches.length === 1) return { running: exactNameMatches[0] };
	if (exactNameMatches.length > 1) {
		return {
			error: `Multiple subagents named "${query}". Use the id instead.`,
		};
	}

	const normalizedQuery = query.toLowerCase();
	const ciMatches = [...runningSubagents.values()].filter((agent) => agent.name.toLowerCase() === normalizedQuery);
	if (ciMatches.length === 1) return { running: ciMatches[0] };
	if (ciMatches.length > 1) {
		return {
			error: `Multiple subagents named "${query}". Use the id instead.`,
		};
	}

	return { error: `No running subagent matches "${query}".` };
}

export function findTrackedSubagent(query: string): {
	id?: string;
	running?: RunningSubagent;
	cached?: CompletedSubagentResult;
	error?: string;
} {
	const cachedById = completedSubagentResults.get(query);
	if (cachedById) return { id: cachedById.id, cached: cachedById };
	const runningById = runningSubagents.get(query);
	if (runningById) return { id: runningById.id, running: runningById };

	const exactCachedMatches = [...completedSubagentResults.values()].filter((agent) => agent.name === query);
	if (exactCachedMatches.length === 1) {
		return { id: exactCachedMatches[0].id, cached: exactCachedMatches[0] };
	}
	if (exactCachedMatches.length > 1) {
		return {
			error: `Multiple completed subagents match "${query}". Use the id instead.`,
		};
	}

	const exactRunningMatches = [...runningSubagents.values()].filter((agent) => agent.name === query);
	if (exactRunningMatches.length === 1) {
		return { id: exactRunningMatches[0].id, running: exactRunningMatches[0] };
	}
	if (exactRunningMatches.length > 1) {
		return {
			error: `Multiple running subagents match "${query}". Use the id instead.`,
		};
	}

	const normalizedQuery = query.toLowerCase();
	const ciCachedMatches = [...completedSubagentResults.values()].filter(
		(agent) => agent.name.toLowerCase() === normalizedQuery,
	);
	if (ciCachedMatches.length === 1) {
		return { id: ciCachedMatches[0].id, cached: ciCachedMatches[0] };
	}
	if (ciCachedMatches.length > 1) {
		return {
			error: `Multiple completed subagents match "${query}". Use the id instead.`,
		};
	}

	const ciRunningMatches = [...runningSubagents.values()].filter(
		(agent) => agent.name.toLowerCase() === normalizedQuery,
	);
	if (ciRunningMatches.length === 1) {
		return { id: ciRunningMatches[0].id, running: ciRunningMatches[0] };
	}
	if (ciRunningMatches.length > 1) {
		return {
			error: `Multiple running subagents match "${query}". Use the id instead.`,
		};
	}

	return { error: `No subagent matches "${query}".` };
}

export async function stopRunningSubagent(
	running: RunningSubagent,
	closeBlock: (running: RunningSubagent) => Promise<void>,
): Promise<void> {
	clearSubagentShutdownTimer(running);
	running.abortController?.abort();

	// Always kill the child process or block regardless of abortController.
	// abortController only stops the watcher polling loop; the child would
	// otherwise keep running and deliver stale results via steer.
	if (running.childProcess?.pid) {
		try {
			process.kill(-running.childProcess.pid, "SIGTERM");
		} catch {
			running.childProcess.kill("SIGTERM");
		}
	}
	try {
		await closeBlock(running);
	} catch {} finally {
		disposeSubagentLaunchCapsule(running);
	}
	releaseSpawnWidthSlot(running);
}

export function getStartedSubagentDetails(
	running: RunningSubagent,
): StartedSubagentToolDetails & Record<string, unknown> {
	return {
		id: running.id,
		name: running.name,
		title: running.title,
		task: running.task,
		agent: running.agent,
		sessionFile: running.noSession ? undefined : running.sessionFile,
		noSession: running.noSession,
		status: "started" as const,
		mode: running.mode,
		deliveryState: running.deliveryState,
		parentClosePolicy: running.parentClosePolicy,
		launch: running.launch ?? "async",
		autoExit: running.autoExit,
	};
}

function getOneWayStartedText(running: RunningSubagent): string {
	return (
		`Sub-agent "${running.name}" launched one-way with id ${running.id}. ` +
		"No result will reach this chat. Continue your own work; do not wait for it or claim its results."
	);
}

function getStartedSubagentResult(running: RunningSubagent) {
	if (running.launch === "one-way") {
		// Nothing will come back, so the parent turn must not stop for it.
		return {
			content: [{ type: "text" as const, text: getOneWayStartedText(running) }],
			details: getStartedSubagentDetails(running),
			...getSubagentBatchStopMetadata(),
		};
	}
	const isAsync = running.launch !== "blocking";
	if (isAsync) requestSubagentBatchStop();
	return {
		content: [
			{
				type: "text" as const,
				text:
					`Sub-agent "${running.name}" launched ${isAsync ? "async" : "sync"} with id ${running.id}. ` +
					(isAsync
						? `Results will be delivered automatically as a steer message when it finishes. `
						: `The parent is waiting for this result before continuing. `) +
					`Use this exact id if you need to resume or stop this child.`,
			},
		],
		details: getStartedSubagentDetails(running),
		...getSubagentBatchStopMetadata(),
	};
}

export async function getLaunchedSubagentResult(
	running: RunningSubagent,
	runtime: RunningRegistryRuntime,
	signal?: AbortSignal,
) {
	const parentShouldWait = shouldAwaitSubagentLaunch(running);
	if (!parentShouldWait) return getStartedSubagentResult(running);
	const result = await runtime.waitForSubagentResult({ id: running.id }, signal);
	if (running.launch === "one-way") return getOneWayAwaitedResult(running, result, runtime);
	// The parent waited, so the report is already in this tool result. The
	// coordinator-only turn stop exists for async launches only; a stop mark
	// here would end the turn before the model reads the report.
	return runtime.asSubagentToolResult(result);
}

/**
 * A headless parent waits for a one-way child so its process outlives the
 * child, but only a short status enters the chat, never the result.
 */
function getOneWayAwaitedResult(running: RunningSubagent, result: unknown, runtime: RunningRegistryRuntime) {
	const waited = runtime.asSubagentToolResult(result);
	const completed = completedSubagentResults.get(running.id);
	if (!completed) return waited;
	// The UI renders details too, so drop the report there as well.
	const { summary: _summary, ...details } = (waited.details ?? {}) as Record<string, unknown>;
	return {
		...waited,
		content: [{ type: "text" as const, text: formatOneWayStatus(completed, runtime.formatElapsed) }],
		details: { ...details, launch: "one-way" },
	};
}

/**
 * Whether the parent should await this subagent launch synchronously instead
 * of returning a started result. True when the agent is blocking
 * (`launch: blocking` in frontmatter) OR when the current
 * tool batch was marked blocking by the message_end mixed-batch classifier.
 *
 * Shared between the subagent and subagent_resume tools so both paths agree
 * on the await decision and inherit the same mixed-batch sync semantics.
 */
export function shouldAwaitSubagentLaunch(
	running: Pick<RunningSubagent, "blocking" | "launch">,
): boolean {
	// A sibling tool in the batch must not make the parent wait for a child
	// whose result it never reads; only a headless parent blocks it explicitly.
	if (running.launch === "one-way") return running.blocking ?? false;
	return (running.blocking ?? false) || isSubagentBatchBlocking();
}

export function deliverCompletedSubagentResultViaSteer(
	pi: Pick<ExtensionAPI, "sendMessage">,
	cached: CompletedSubagentResult,
	formatElapsed: (elapsed: number) => string,
): CompletedSubagentResult {
	return deliverCompletedSubagentResult(pi, cached, formatElapsed);
}

export function routeUnawaitedSubagentCompletion(
	pi: ExtensionAPI,
	running: RunningSubagent,
	result: SubagentResult,
	formatElapsed: (elapsed: number) => string,
	updateWidget: () => void,
): CompletedSubagentResult {
	const routed = routeSubagentOutcome({
		pi,
		running,
		result,
		formatElapsed,
		updateWidget,
	});
	if (routed.kind !== "completion") {
		throw new Error("routeUnawaitedSubagentCompletion received a child ping result");
	}
	return routed.completed;
}

function handleUnawaitedSubagentOutcome(
	pi: ExtensionAPI,
	running: RunningSubagent,
	result: SubagentResult,
	formatElapsed: (elapsed: number) => string,
	updateWidget: () => void,
): void {
	routeSubagentOutcome({
		pi,
		running,
		result,
		formatElapsed,
		updateWidget,
	});
}

export function wireSubagentSteerBack(
	pi: ExtensionAPI,
	running: RunningSubagent,
	watchPromise: Promise<SubagentResult>,
	formatElapsed: (elapsed: number) => string,
	updateWidget: () => void,
): void {
	watchPromise
		.then((result) => {
			handleUnawaitedSubagentOutcome(pi, running, result, formatElapsed, updateWidget);
		})
		.catch((err) => {
			releaseSpawnWidthSlot(running);
			runningSubagents.delete(running.id);
			updateWidget();
			if (running.rexHandedOff || !claimRexChildDelivery(running)) return;
			if (running.launch === "one-way" && !running.resultOwner) {
				noticeOneWayWatchError(running.name, err);
				return;
			}
			outstandingWork.delivery(running.id, () => pi.sendMessage(
				{
					customType: "subagent_result",
					content: `Sub-agent "${running.name}" error: ${err?.message ?? String(err)}`,
					display: true,
					details: {
						id: running.id,
						name: running.name,
						task: running.task,
						deliveryState: running.deliveryState,
						parentClosePolicy: running.parentClosePolicy,
						error: err?.message,
					},
				},
				{ triggerTurn: true, deliverAs: "steer" },
			));
		});
}
