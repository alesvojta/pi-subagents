import { execFileSync } from "node:child_process";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SESSION = new RegExp(`^session:${UUID}$`, "i");
export const BLOCK = new RegExp(`^block:${UUID}$`, "i");
export const WINDOW = new RegExp(`^window:${UUID}$`, "i");
export const OPTIONS = { encoding: "utf8" as const, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 };

export interface RexTarget {
	sessionId: string;
	blockId: string;
}

/** Captured at creation, never reconstructed from a focused block or a later caller. */
export interface RexChildTarget extends RexTarget {
	parentBlockId: string;
}

export function rexChildTarget(parent: RexTarget, blockId: string): RexChildTarget {
	if (!SESSION.test(parent.sessionId) || !BLOCK.test(parent.blockId) || !BLOCK.test(blockId) || blockId === parent.blockId) {
		throw new Error("Invalid Rex child ownership");
	}
	return { sessionId: parent.sessionId, blockId, parentBlockId: parent.blockId };
}

/** The caller's session is resolved once per process; moving the parent's own window is not followed. */
const blockSessions = new Map<string, string>();

/** The session that holds a block now; Rex accepts a full block ID wherever a session goes. */
function locateRexBlock(blockId: string): string | null {
	try {
		const value = JSON.parse(execFileSync("rex", ["--autostart=false", "block", "inspect", blockId, "--json", "-s", blockId],
			{ ...OPTIONS, stdio: "pipe" }));
		return value?.block?.block_id === blockId && SESSION.test(value?.session_id ?? "") ? value.session_id : null;
	} catch {
		return null;
	}
}

function rexBlockSession(blockId: string): string | null {
	const cached = blockSessions.get(blockId);
	if (cached) return cached;
	const sessionId = locateRexBlock(blockId);
	if (sessionId) blockSessions.set(blockId, sessionId);
	return sessionId;
}

/**
 * `rex window move --to` carries a child's window, still running, into another session. The block ID
 * is the one this parent created, so the child is followed there rather than reported gone.
 */
export function followRexBlock<T extends RexTarget>(target: T): T {
	try {
		inspectRexBlock(target, true);
		return target;
	} catch (error) {
		const sessionId = locateRexBlock(target.blockId);
		if (!sessionId || sessionId === target.sessionId) throw error;
		const moved = { ...target, sessionId };
		inspectRexBlock(moved);
		return moved;
	}
}

/**
 * Rex terminals set only REX_BLOCK; the session is looked up from the block.
 * An explicit REX_SESSION is still honored, but must name the block's own session.
 */
export function rexCaller(env: NodeJS.ProcessEnv = process.env): RexTarget | null {
	const blockId = env.REX_BLOCK ?? "";
	const explicit = env.REX_SESSION;
	if (!BLOCK.test(blockId) || (explicit !== undefined && !SESSION.test(explicit))) return null;
	const sessionId = rexBlockSession(blockId);
	if (!sessionId || (explicit !== undefined && explicit !== sessionId)) return null;
	return { sessionId, blockId };
}

export function scopedArgs(target: RexTarget, args: string[]): string[] {
	if (!SESSION.test(target.sessionId) || !BLOCK.test(target.blockId)) throw new Error("Invalid Rex session/block identity");
	return ["--autostart=false", ...args, "-s", target.sessionId];
}

function json(target: RexTarget, args: string[], options: typeof OPTIONS & { stdio?: "pipe" } = OPTIONS): any {
	return JSON.parse(execFileSync("rex", scopedArgs(target, args), options));
}

/** `quiet` keeps Rex's error text off the terminal when a failure is an expected answer. */
export function inspectRexBlock(target: RexTarget, quiet = false): { block_id: string; window_id: string; label?: string } {
	const value = json(target, ["block", "inspect", target.blockId, "--json"], quiet ? { ...OPTIONS, stdio: "pipe" } : OPTIONS);
	if (value?.session_id !== target.sessionId || value?.block?.block_id !== target.blockId ||
		!WINDOW.test(value?.block?.window_id ?? "")) {
		throw new Error("Rex did not return the requested block in its owning session");
	}
	return value.block;
}

export function requireRexCaller(): RexTarget {
	const target = rexCaller();
	if (!target) throw new Error("Rex requires a REX_BLOCK that Rex can resolve to its session; no backend fallback is allowed");
	inspectRexBlock(target);
	return target;
}

/**
 * Pi runs inside Rex when its REX_BLOCK resolves to a live block in its own session.
 * Partial or stale identities fail closed. A missing `rex` CLI fails the lookup by itself.
 */
export function isInsideRex(): boolean {
	try {
		requireRexCaller();
		return true;
	} catch {
		return false;
	}
}

export const REX_SETUP_HINT = "Start pi inside a Rex terminal (it sets REX_BLOCK).";

export function requireInsideRex(): void {
	if (!isInsideRex()) {
		throw new Error(`Pi is not running inside Rex, or its Rex caller identity is incomplete or stale. No backend fallback is allowed. ${REX_SETUP_HINT}`);
	}
}

/**
 * Interactive children open a Rex pane, so they need a parent running in Rex.
 * There is no silent switch to a background run: launch, resume, and timeout
 * wrap-up all fail with the same error outside Rex.
 */
export function assertInteractiveChildInRex(agent: string, inRex: boolean = isInsideRex()): void {
	if (inRex) return;
	throw new Error(
		`Interactive child "${agent}" needs Pi running inside Rex. Start Pi in a Rex block, or set "mode: background" for this agent.`,
	);
}

export function childTarget(surface: string, owned?: RexChildTarget): RexTarget {
	let target: RexTarget;
	if (owned) {
		// Saved ownership allows cleanup after the parent has gone. Validate the child, not the parent.
		rexChildTarget({ sessionId: owned.sessionId, blockId: owned.parentBlockId }, owned.blockId);
		if (surface !== owned.blockId) throw new Error("Rex child surface does not match saved ownership");
		target = owned;
	} else {
		const caller = requireRexCaller();
		if (surface === caller.blockId) throw new Error("Refusing to control the Rex caller's own block as a child");
		target = { sessionId: caller.sessionId, blockId: surface };
	}
	return followRexBlock(target);
}
