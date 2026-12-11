import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { BlockGoneError, watchRexChildExit } from "./events.ts";
import {
	followOwnedBlock,
	followRexBlock,
	inspectRexBlock,
	OPTIONS,
	type OwnedBlock,
	ownedBlock,
	requireOwnRexBlock,
	scopedArgs,
} from "./identity.ts";
import { placeRexBlock, type RexPlacementContext } from "./placement.ts";

const execAsync = promisify(execFile);

/** Start the existing capsule runner directly. No shell input, startup delay, or focus transaction. */
export function openBlock(
	name: string,
	argv: string[],
	cwd: string,
	placement?: RexPlacementContext,
): string {
	const parent = requireOwnRexBlock();
	if (argv.length === 0) throw new Error("Rex child launch requires an explicit command");
	return placeRexBlock(parent, name, argv, cwd, placement);
}

export function readBlockScreen(owned: OwnedBlock): string {
	const target = followOwnedBlock(owned);
	return execFileSync("rex", scopedArgs(target, ["capture", "-b", target.blockId, "--trim", "--unwrap"]), OPTIONS);
}

export async function readBlockScreenAsync(owned: OwnedBlock): Promise<string> {
	const target = followOwnedBlock(owned);
	const { stdout } = await execAsync("rex", scopedArgs(target, ["capture", "-b", target.blockId, "--trim", "--unwrap"]), OPTIONS);
	return stdout;
}

export function tailLines(text: string, lines: number): string {
	const split = text.split("\n");
	if (split.length <= lines) return text;
	return split.slice(-lines).join("\n");
}

/** A TCP port a program in a block listens on, as Rex's terminal `ports` method reports it. */
export interface BlockPort {
	address: string;
	port: number;
	/** Name of the process that holds the port, when Rex could look at it. */
	process?: string;
}

/**
 * TCP ports that programs in an owned block listen on, lowest first. Null when Rex
 * cannot say: the block is gone, Rex is unreachable, or the server is too old.
 * Rex may need a moment to see a port a program just opened.
 */
export function readBlockPorts(owned: OwnedBlock): BlockPort[] | null {
	try {
		const target = followOwnedBlock(owned);
		const reply = JSON.parse(execFileSync("rex", scopedArgs(target, ["block", "call", "-b", target.blockId, "ports"]),
			{ ...OPTIONS, timeout: 5000, stdio: "pipe" }));
		if (!Array.isArray(reply?.ports)) return null;
		const names = new Map<number, string>();
		for (const proc of Array.isArray(reply.processes) ? reply.processes : []) {
			if (typeof proc?.pid === "number" && typeof proc?.name === "string") names.set(proc.pid, proc.name);
		}
		const ports = new Map<string, BlockPort>();
		for (const entry of reply.ports) {
			if (typeof entry?.port !== "number" || typeof entry?.address !== "string") continue;
			const name = names.get(entry.pid);
			ports.set(`${entry.address}:${entry.port}`, { address: entry.address, port: entry.port, ...(name ? { process: name } : {}) });
		}
		return [...ports.values()].sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
	} catch {
		return null;
	}
}

export function closeBlock(owned: OwnedBlock): void {
	const target = followOwnedBlock(owned);
	execFileSync("rex", scopedArgs(target, ["block", "close", target.blockId]), OPTIONS);
}

/** Event-driven: one shared `rex events` stream per session reports the exit, including with --keep-open. */
export async function waitForBlockExit(owned: OwnedBlock, signal: AbortSignal): Promise<number> {
	return watchRexChildExit(followOwnedBlock(owned), signal);
}

const managedChildTitles = new Map<string, string>();
const titleBody = (title: string) => title.replace(/^(?:\[[^\]]+\]\s*)+/, "").trim();

/** Optional title tool changes only its launch-owned label, preserving manual edits and existing tags. */
export function renameRexChild(title: string): boolean {
	const own = requireOwnRexBlock();
	if (!process.env.PI_SUBAGENT_NAME || process.env.PI_SUBAGENT_BLOCK !== own.blockId) return false;
	const current = inspectRexBlock(own).label ?? "";
	const key = `${own.sessionId}:${own.blockId}`;
	const expected = managedChildTitles.get(key) ?? process.env.PI_SUBAGENT_INITIAL_TITLE;
	if (expected === undefined || titleBody(current) !== titleBody(expected)) return false;
	const tags = current.match(/^(?:\[[^\]]+\]\s*)+/)?.[0].trim();
	const next = tags ? `${tags} ${titleBody(title)}`.trim() : title.trim();
	execFileSync("rex", [...scopedArgs(own, ["block", "rename"]), "--", own.blockId, next], OPTIONS);
	managedChildTitles.set(key, next);
	return true;
}

/**
 * Focus an owned child or job block, optionally zoomed to fill its window. The target is always
 * the saved full block ID with an explicit session, never a label, which can also name a window.
 * Placement is unaffected: later launches still anchor on the parent's REX_BLOCK.
 */
export function focusBlock(owned: OwnedBlock, options: { zoom?: boolean } = {}): void {
	const parent = requireOwnRexBlock();
	if (owned.sessionId !== parent.sessionId) throw new Error("Refusing to focus a block from another Rex session");
	ownedBlock({ sessionId: owned.sessionId, blockId: owned.parentBlockId }, owned.blockId);
	if (owned.blockId === parent.blockId) throw new Error("Refusing to focus the Rex parent's own block as a child");
	let target: OwnedBlock = owned;
	try {
		target = followRexBlock(owned);
	} catch {
		// A block that is in no session gets Rex's own not-found answer below.
	}
	const quiet = { ...OPTIONS, stdio: "pipe" as const };
	const run = (args: string[]) => {
		try {
			execFileSync("rex", scopedArgs(target, args), quiet);
		} catch (error) {
			const stderr = String((error as { stderr?: unknown })?.stderr ?? "");
			if (stderr.includes(`target "${owned.blockId}" not found`)) throw new BlockGoneError(owned.blockId, "no longer exists");
			throw new Error(stderr.trim().replace(/^Error:\s*/, "") || (error as Error).message);
		}
	};
	run(["focus", owned.blockId]);
	if (options.zoom) run(["zoom", "-b", owned.blockId, "--on"]);
}
