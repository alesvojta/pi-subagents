import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

export function getSubagentExitSidecarPath(sessionFile: string): string {
	return `${sessionFile}.exit`;
}

/**
 * True once the child has published an outcome of its own. The parent checks
 * this before starting a timeout kill: a child that already recorded a verdict
 * finished on its own terms and must not be relabelled as a runaway.
 */
export function hasSubagentExitSidecar(sessionFile: string): boolean {
	return existsSync(getSubagentExitSidecarPath(sessionFile));
}

export function clearSubagentExitSidecar(sessionFile: string): void {
	rmSync(getSubagentExitSidecarPath(sessionFile), { force: true });
}

/**
 * Write the child's exit outcome. Returns false when an outcome already owns
 * this child and the write was refused, so callers never record a verdict the
 * parent will not see.
 */
export function writeSubagentExitSidecar(
	sessionFile: string,
	payload: object,
	opts?: { supersede?: boolean },
): boolean {
	const exitFile = getSubagentExitSidecarPath(sessionFile);
	if (existsSync(exitFile)) {
		if (!opts?.supersede) return false;
		try {
			const existing = JSON.parse(readFileSync(exitFile, "utf8")) as {
				type?: unknown;
			};
			if (existing.type !== "error") return false;
		} catch {
			// A consumed or unreadable sidecar carries no verdict worth protecting.
			// Let a genuine completion replace it.
		}
	}
	writeFileSync(exitFile, JSON.stringify(payload), "utf8");
	return true;
}

export interface ChildExit {
	reason: "done" | "ping" | "exited" | "error";
	exitCode: number;
	outputTokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	/** Set when the child's exit was owned by its context-warning policy. */
	completionReason?: "context-pressure" | "context-pressure-failure";
	ping?: { name: string; message: string };
	errorMessage?: string;
}

function withDefinedTokens(obj: ChildExit, tokens: number | undefined): ChildExit {
	if (tokens !== undefined) {
		obj.outputTokens = tokens;
	}
	return obj;
}

function withDefinedContextUsage(
	obj: ChildExit,
	contextTokens: number | undefined,
	contextWindow: number | undefined,
): ChildExit {
	if (contextTokens !== undefined && contextWindow !== undefined) {
		obj.contextTokens = contextTokens;
		obj.contextWindow = contextWindow;
	}
	return obj;
}

function withDefinedCompletionReason(obj: ChildExit, reason: unknown): ChildExit {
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
 * consumeSubagentExitSignal and waitForChildExit decode the same way.
 */
export function interpretExitSidecar(data: any): ChildExit {
	const tokens = typeof data?.outputTokens === "number" ? data.outputTokens : undefined;
	const contextTokens = typeof data?.contextTokens === "number" ? data.contextTokens : undefined;
	const contextWindow = typeof data?.contextWindow === "number" ? data.contextWindow : undefined;
	const withUsage = (result: ChildExit) =>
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

export function consumeSubagentExitSignal(sessionFile: string): ChildExit | null {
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
