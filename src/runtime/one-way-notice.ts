import type { CompletedSubagentResult } from "../types.ts";

/**
 * Outcome text for one-way children. Their result never reaches the
 * parent chat, so a success stays silent and a failure becomes a short UI
 * notice; a headless parent that had to wait gets the same short status as
 * its tool result.
 */

type OneWayNoticeLevel = "info" | "warning" | "error";
type OneWayNoticeSink = (message: string, level: OneWayNoticeLevel) => void;

let noticeSink: OneWayNoticeSink | undefined;

/** Set at session start from the parent's UI; undefined without a UI. */
export function setOneWayNoticeSink(sink: OneWayNoticeSink | undefined): void {
	noticeSink = sink;
}

const REASON_LIMIT = 300;

function firstLine(text: string | undefined): string | undefined {
	const trimmed = text?.trim();
	if (!trimmed) return undefined;
	return trimmed.length > REASON_LIMIT ? `${trimmed.slice(0, REASON_LIMIT)}…` : trimmed;
}

function sessionSuffix(completed: Pick<CompletedSubagentResult, "sessionFile">): string {
	return completed.sessionFile ? `\nSession: ${completed.sessionFile}` : "";
}

/** One-paragraph status for a headless parent that waited for a one-way child. */
export function formatOneWayStatus(
	completed: CompletedSubagentResult,
	formatElapsed: (elapsed: number) => string,
): string {
	const outcome = getOneWayOutcomeHeadline(completed, formatElapsed);
	return `${outcome}\nIts result is not part of this chat; check the files it was asked to write.`;
}

function getOneWayOutcomeHeadline(
	completed: CompletedSubagentResult,
	formatElapsed: (elapsed: number) => string,
): string {
	const name = `One-way child "${completed.name}"`;
	const elapsed = formatElapsed(completed.elapsed);
	if (completed.timedOut) {
		const limit = completed.timedOut === "idle-timeout" ? "idle timeout" : "timeout";
		return `${name} was stopped by its ${limit} after ${elapsed}.`;
	}
	if (completed.status === "cancelled") return `${name} was cancelled after ${elapsed}.`;
	if (completed.status === "completed") return `${name} completed (${elapsed}).`;
	const reason = firstLine(completed.errorMessage) ?? firstLine(completed.summary);
	return `${name} failed after ${elapsed}${reason ? `: ${reason}` : "."}`;
}

/** Tell the operator about a one-way child that did not complete. */
export function noticeOneWayOutcome(
	completed: CompletedSubagentResult,
	formatElapsed: (elapsed: number) => string,
): void {
	// Success and an operator's own cancel need no notice.
	if (completed.status === "completed" || completed.status === "cancelled") return;
	const level: OneWayNoticeLevel = completed.timedOut ? "warning" : "error";
	noticeSink?.(`${getOneWayOutcomeHeadline(completed, formatElapsed)}${sessionSuffix(completed)}`, level);
}

/** Tell the operator that watching a one-way child failed. */
export function noticeOneWayWatchError(name: string, error: unknown): void {
	const message = error instanceof Error ? error.message : String(error);
	noticeSink?.(`One-way child "${name}" error: ${message}`, "error");
}
