import { existsSync, readFileSync } from "node:fs";
import { clearSubagentExitSidecar, getSubagentExitSidecarPath } from "../session/exit-sidecar.ts";
import { waitForRexExit } from "../rex/blocks.ts";
import type { RexChildTarget } from "../rex/identity.ts";

export interface PollResult {
	reason: "done" | "ping" | "sentinel" | "error";
	exitCode: number;
	outputTokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	/** Set when the child's exit was owned by its context-warning policy. */
	completionReason?: "context-pressure" | "context-pressure-failure";
	ping?: { name: string; message: string };
	errorMessage?: string;
}

/**
 * Interpret an `.exit` sidecar payload. Centralized so both
 * consumeSubagentExitSignal and pollForExit decode the same way.
 */
function withDefinedTokens(obj: PollResult, tokens: number | undefined): PollResult {
	if (tokens !== undefined) {
		obj.outputTokens = tokens;
	}
	return obj;
}

function withDefinedContextUsage(
	obj: PollResult,
	contextTokens: number | undefined,
	contextWindow: number | undefined,
): PollResult {
	if (contextTokens !== undefined && contextWindow !== undefined) {
		obj.contextTokens = contextTokens;
		obj.contextWindow = contextWindow;
	}
	return obj;
}

function withDefinedCompletionReason(obj: PollResult, reason: unknown): PollResult {
	if (reason === "context-pressure") {
		obj.completionReason = "context-pressure";
	}
	if (reason === "context-pressure-failure") {
		obj.completionReason = "context-pressure-failure";
	}
	return obj;
}

/**
 * Interpret an `.exit` sidecar payload. Centralized so both
 * consumeSubagentExitSignal and pollForExit decode the same way.
 */
function interpretExitSidecar(data: any): PollResult {
	const tokens = typeof data?.outputTokens === "number" ? data.outputTokens : undefined;
	const contextTokens = typeof data?.contextTokens === "number" ? data.contextTokens : undefined;
	const contextWindow = typeof data?.contextWindow === "number" ? data.contextWindow : undefined;
	const withUsage = (result: PollResult) =>
		withDefinedCompletionReason(
			withDefinedContextUsage(withDefinedTokens(result, tokens), contextTokens, contextWindow),
			data?.completionReason,
		);
	if (data?.type === "ping") {
		return withUsage({
			reason: "ping" as const,
			exitCode: 0,
			ping: {
				name: data.name ?? "subagent",
				message: data.message ?? "",
			},
		});
	}
	if (data?.type === "error") {
		const errorMessage =
			typeof data.errorMessage === "string" && data.errorMessage.trim() !== ""
				? data.errorMessage
				: "Subagent exited with stopReason=error (no errorMessage in sidecar).";
		return withUsage({ reason: "error" as const, exitCode: 1, errorMessage });
	}
	return withUsage({ reason: "done" as const, exitCode: 0 });
}

export const __pollForExitTest__ = { interpretExitSidecar };

export function consumeSubagentExitSignal(sessionFile: string): PollResult | null {
	const exitFile = getSubagentExitSidecarPath(sessionFile);
	if (!existsSync(exitFile)) return null;

	try {
		const parsed = JSON.parse(readFileSync(exitFile, "utf8"));
		if (!parsed || typeof parsed !== "object") return null;
		clearSubagentExitSidecar(sessionFile);
		return interpretExitSidecar(parsed);
	} catch {
		return null;
	}
}

export async function pollForExit(
	surface: string,
	signal: AbortSignal,
	options: {
		interval: number;
		sessionFile?: string;
		onTick?: (elapsed: number) => void;
		rexTarget?: RexChildTarget;
	},
): Promise<PollResult> {
	const start = Date.now();
	if (signal.aborted) throw new Error("Aborted while waiting for subagent to finish");
	const readOutcome = () => options.sessionFile ? consumeSubagentExitSignal(options.sessionFile) : null;
	const ready = readOutcome();
	if (ready) return ready;
	const waiterAbort = new AbortController();
	const waiter = waitForRexExit(surface, waiterAbort.signal, options.rexTarget).then(
		(exitCode): PollResult => readOutcome() ?? { reason: "sentinel", exitCode },
		(error): PollResult => { const outcome = readOutcome(); if (outcome) return outcome; throw error; },
	);
	let timer: ReturnType<typeof setInterval> | undefined;
	let onAbort: () => void = () => {};
	const sidecar = new Promise<PollResult>((resolve, reject) => {
		onAbort = () => reject(new Error("Aborted while waiting for subagent to finish"));
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		timer = setInterval(() => {
			try {
				const outcome = readOutcome();
				if (outcome) resolve(outcome);
				else options.onTick?.(Math.floor((Date.now() - start) / 1000));
			} catch (error) { reject(error); }
		}, Math.max(1, options.interval));
	});
	try {
		return await Promise.race([waiter, sidecar]);
	} finally {
		clearInterval(timer);
		signal.removeEventListener("abort", onAbort);
		waiterAbort.abort();
		await waiter.catch(() => {});
	}
}
