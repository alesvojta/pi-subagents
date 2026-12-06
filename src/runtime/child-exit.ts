import { waitForBlockExit } from "../rex/blocks.ts";
import type { OwnedBlock } from "../rex/identity.ts";
import { type ChildExit, consumeSubagentExitSignal } from "../session/exit-sidecar.ts";

/**
 * Wait for an interactive child to finish. The child's own `.exit` sidecar wins;
 * otherwise Rex reports the block's exit status as `exited`.
 */
export async function waitForChildExit(
	block: OwnedBlock,
	signal: AbortSignal,
	options: {
		interval: number;
		sessionFile?: string;
		onTick?: (elapsed: number) => void;
	},
): Promise<ChildExit> {
	const start = Date.now();
	if (signal.aborted) throw new Error("Aborted while waiting for subagent to finish");
	const readOutcome = () => options.sessionFile ? consumeSubagentExitSignal(options.sessionFile) : null;
	const ready = readOutcome();
	if (ready) return ready;
	const waiterAbort = new AbortController();
	const waiter = waitForBlockExit(block, waiterAbort.signal).then(
		(exitCode): ChildExit => readOutcome() ?? { reason: "exited", exitCode },
		(error): ChildExit => { const outcome = readOutcome(); if (outcome) return outcome; throw error; },
	);
	let timer: ReturnType<typeof setInterval> | undefined;
	let onAbort: () => void = () => {};
	const sidecar = new Promise<ChildExit>((resolve, reject) => {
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
