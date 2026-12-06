import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { watchRexChildExit } from "./events.ts";
import {
	childTarget,
	followRexBlock,
	inspectRexBlock,
	OPTIONS,
	type RexChildTarget,
	requireRexCaller,
	rexChildTarget,
	scopedArgs,
} from "./identity.ts";
import { placeRexBlock, type RexPlacementContext } from "./placement.ts";

const execAsync = promisify(execFile);

/** Start the existing capsule runner directly. No shell input, startup delay, or focus transaction. */
export function createRexCommandSurface(
	name: string,
	argv: string[],
	cwd: string,
	placement?: RexPlacementContext,
): string {
	const caller = requireRexCaller();
	if (argv.length === 0) throw new Error("Rex child launch requires an explicit command");
	return placeRexBlock(caller, name, argv, cwd, placement);
}

export function readRexScreen(surface: string, owned?: RexChildTarget): string {
	const target = childTarget(surface, owned);
	return execFileSync("rex", scopedArgs(target, ["capture", "-b", surface, "--trim", "--unwrap"]), OPTIONS);
}

export async function readRexScreenAsync(surface: string, owned?: RexChildTarget): Promise<string> {
	const target = childTarget(surface, owned);
	const { stdout } = await execAsync("rex", scopedArgs(target, ["capture", "-b", surface, "--trim", "--unwrap"]), OPTIONS);
	return stdout;
}

export function tailLines(text: string, lines: number): string {
	const split = text.split("\n");
	if (split.length <= lines) return text;
	return split.slice(-lines).join("\n");
}

export function closeRexSurface(surface: string, owned?: RexChildTarget): void {
	const target = childTarget(surface, owned);
	execFileSync("rex", scopedArgs(target, ["block", "close", surface]), OPTIONS);
}

/** Event-driven: one shared `rex events` stream per session reports the exit, including with --keep-open. */
export async function waitForRexExit(surface: string, signal: AbortSignal, owned?: RexChildTarget): Promise<number> {
	const target = childTarget(surface, owned);
	return watchRexChildExit(target, signal);
}

const managedChildTitles = new Map<string, string>();
const titleBody = (title: string) => title.replace(/^(?:\[[^\]]+\]\s*)+/, "").trim();

/** Optional title tool changes only its launch-owned label, preserving manual edits and existing tags. */
export function renameRexChild(title: string): boolean {
	const caller = requireRexCaller();
	if (!process.env.PI_SUBAGENT_NAME || process.env.PI_SUBAGENT_SURFACE !== caller.blockId) return false;
	const current = inspectRexBlock(caller).label ?? "";
	const key = `${caller.sessionId}:${caller.blockId}`;
	const expected = managedChildTitles.get(key) ?? process.env.PI_SUBAGENT_INITIAL_TITLE;
	if (expected === undefined || titleBody(current) !== titleBody(expected)) return false;
	const tags = current.match(/^(?:\[[^\]]+\]\s*)+/)?.[0].trim();
	const next = tags ? `${tags} ${titleBody(title)}`.trim() : title.trim();
	execFileSync("rex", [...scopedArgs(caller, ["block", "rename"]), "--", caller.blockId, next], OPTIONS);
	managedChildTitles.set(key, next);
	return true;
}

/** The owned pane no longer exists: Rex answered `not found` for exactly that block. */
export class RexPaneGoneError extends Error {
	constructor(blockId: string) {
		super(`Rex pane ${blockId} no longer exists`);
		this.name = "RexPaneGoneError";
	}
}

/**
 * Focus an owned child or job pane, optionally zoomed to fill its window. The target is always
 * the saved full block ID with an explicit session, never a label, which can also name a window.
 * Placement is unaffected: later launches still anchor on the caller's REX_BLOCK.
 */
export function focusRexChild(owned: RexChildTarget, options: { zoom?: boolean } = {}): void {
	const caller = requireRexCaller();
	if (owned.sessionId !== caller.sessionId) throw new Error("Refusing to focus a pane from another Rex session");
	rexChildTarget({ sessionId: owned.sessionId, blockId: owned.parentBlockId }, owned.blockId);
	if (owned.blockId === caller.blockId) throw new Error("Refusing to focus the Rex caller's own block as a child");
	let target: RexChildTarget = owned;
	try {
		target = followRexBlock(owned);
	} catch {
		// A pane that is in no session gets Rex's own not-found answer below.
	}
	const quiet = { ...OPTIONS, stdio: "pipe" as const };
	const run = (args: string[]) => {
		try {
			execFileSync("rex", scopedArgs(target, args), quiet);
		} catch (error) {
			const stderr = String((error as { stderr?: unknown })?.stderr ?? "");
			if (stderr.includes(`target "${owned.blockId}" not found`)) throw new RexPaneGoneError(owned.blockId);
			throw new Error(stderr.trim().replace(/^Error:\s*/, "") || (error as Error).message);
		}
	};
	run(["focus", owned.blockId]);
	if (options.zoom) run(["zoom", "-b", owned.blockId, "--on"]);
}
