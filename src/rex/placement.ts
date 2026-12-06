import { execFileSync } from "node:child_process";
import { BLOCK, OPTIONS, type RexBlock, scopedArgs, WINDOW } from "./identity.ts";

export type RexPlacementPolicy = "auto" | "right" | "down" | "window";

export interface RexPlacementContext {
	policy?: RexPlacementPolicy;
	/** Title of the windows this group opens; defaults to "Agents". */
	windowTitle?: string;
	/** Never split the parent's own block: the group lives only in its own windows. */
	ownWindow?: boolean;
}

export interface RexBlockGeometry {
	blockId: string;
	windowId: string;
	columns: number;
	rows: number;
}

/** `share` is the new block's percentage of the anchor, as `rex split --ratio` expects. */
export type RexPlacementPlan =
	| { kind: "split"; anchor: string; direction: "right" | "below"; share: number }
	| { kind: "window" };

type Rect = [x: number, y: number, width: number, height: number];

/** The parts of `rex session inspect --json` and `rex block call size` that placement reads. */
interface RexLayoutNode {
	block_id?: unknown;
	rect?: unknown;
	split?: { before?: RexLayoutNode; after?: RexLayoutNode };
}
interface RexSessionLayout {
	session_id?: unknown;
	windows?: { window_id?: unknown; layers?: { kind?: unknown; layout?: RexLayoutNode }[] }[];
}
interface RexBlockSize {
	columns?: unknown;
	rows?: unknown;
	desired?: unknown;
}

const isRect = (value: unknown): value is Rect =>
	Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === "number" && Number.isFinite(n));

function collectTiledBlocks(node: RexLayoutNode | undefined, windowId: string, out: { blockId: string; windowId: string; rect: Rect }[]): void {
	if (!node || typeof node !== "object") return;
	if (typeof node.block_id === "string" && isRect(node.rect)) out.push({ blockId: node.block_id, windowId, rect: node.rect });
	collectTiledBlocks(node.split?.before, windowId, out);
	collectTiledBlocks(node.split?.after, windowId, out);
}

/**
 * Rex reports a default size for blocks no client has displayed, including every block in a window
 * created in the background. Measure the whole session against the parent's own displayed size instead:
 * all windows share the client's viewport, and `session inspect` gives each tiled block as a fraction of it.
 * Returns no geometry when the parent's own block is not displayed, so placement falls back to a window.
 */
export function rexLayoutGeometry(
	session: RexSessionLayout,
	own: { sessionId: string; blockId: string },
	size: RexBlockSize,
): Map<string, RexBlockGeometry> {
	const geometry = new Map<string, RexBlockGeometry>();
	const { columns, rows } = size ?? {};
	if (session?.session_id !== own.sessionId || !Array.isArray(size?.desired) || size.desired.length === 0 ||
		typeof columns !== "number" || typeof rows !== "number" || !Number.isSafeInteger(columns) ||
		!Number.isSafeInteger(rows)) return geometry;
	const blocks: { blockId: string; windowId: string; rect: Rect }[] = [];
	for (const window of Array.isArray(session.windows) ? session.windows : []) {
		if (typeof window?.window_id !== "string") continue;
		for (const layer of Array.isArray(window.layers) ? window.layers : []) {
			if (layer?.kind === "tiled") collectTiledBlocks(layer.layout, window.window_id, blocks);
		}
	}
	const parent = blocks.find((block) => block.blockId === own.blockId);
	if (!parent || parent.rect[2] <= 0 || parent.rect[3] <= 0) return geometry;
	const viewport = { columns: columns / parent.rect[2], rows: rows / parent.rect[3] };
	for (const { blockId, windowId, rect } of blocks) {
		geometry.set(blockId, blockId === own.blockId
			? { blockId, windowId, columns, rows }
			: { blockId, windowId, columns: Math.floor(viewport.columns * rect[2]), rows: Math.floor(viewport.rows * rect[3]) });
	}
	return geometry;
}

const DEFAULT_REX_MIN_COLUMNS = 50;
const DEFAULT_REX_MIN_ROWS = 12;

export function resolveRexPlacementPolicy(value = process.env.PI_SUBAGENT_REX_PLACEMENT): RexPlacementPolicy {
	const policy = value?.trim().toLowerCase() || "auto";
	if (policy === "auto" || policy === "right" || policy === "down" || policy === "window") return policy;
	throw new Error(`Invalid PI_SUBAGENT_REX_PLACEMENT value "${value}". Expected auto, right, down, or window.`);
}

function positiveInteger(name: string, fallback: number): number {
	const value = Number(process.env[name]);
	return Number.isInteger(value) && value > 0 ? value : fallback;
}

function rexMinimums(): { columns: number; rows: number } {
	return {
		columns: positiveInteger("PI_SUBAGENT_REX_MIN_COLUMNS", DEFAULT_REX_MIN_COLUMNS),
		rows: positiveInteger("PI_SUBAGENT_REX_MIN_ROWS", DEFAULT_REX_MIN_ROWS),
	};
}

function canSplit(
	block: RexBlockGeometry,
	direction: "right" | "below",
	share: number,
	minimums: { columns: number; rows: number },
): boolean {
	const span = direction === "right" ? block.columns : block.rows;
	const created = Math.floor((span * share) / 100);
	const kept = span - created;
	return direction === "right"
		? Math.min(created, kept) >= minimums.columns && block.rows >= minimums.rows
		: block.columns >= minimums.columns && Math.min(created, kept) >= minimums.rows;
}

/**
 * Geometry rules for `auto`: the first child keeps 62% for the parent
 * when it can, later children halve the largest block this parent already owns,
 * and a window is used only when no split leaves both halves usable.
 */
export function planRexAutoPlacement(input: {
	parent: RexBlockGeometry | null;
	owned: RexBlockGeometry[];
	minimums?: { columns: number; rows: number };
}): RexPlacementPlan {
	const { parent, owned } = input;
	const minimums = input.minimums ?? rexMinimums();
	if (owned.length === 0) {
		if (!parent) return { kind: "window" };
		for (const direction of ["right", "below"] as const) {
			for (const share of [38, 50]) {
				if (canSplit(parent, direction, share, minimums)) return { kind: "split", anchor: parent.blockId, direction, share };
			}
		}
		return { kind: "window" };
	}
	const largestFirst = [...owned].sort((a, b) => b.columns * b.rows - a.columns * a.rows);
	for (const block of largestFirst) {
		const preferred = block.columns >= block.rows * 4 ? "right" : "below";
		for (const direction of [preferred, preferred === "right" ? "below" : "right"] as const) {
			if (canSplit(block, direction, 50, minimums)) return { kind: "split", anchor: block.blockId, direction, share: 50 };
		}
	}
	return { kind: "window" };
}

interface PlacedBlock {
	blockId: string;
	windowId: string;
}

interface RexPlacementGroup {
	blocks: PlacedBlock[];
	windows: number;
}

const placementGroups = new Map<string, RexPlacementGroup>();

function placementGroupKey(own: RexBlock, policy: RexPlacementPolicy, windowTitle: string): string {
	const parentSession =
		process.env.PI_SUBAGENT_SESSION ?? process.env.PI_SUBAGENT_PARENT_SESSION ?? `process:${process.pid}`;
	return `${parentSession}\0${own.sessionId}\0${own.blockId}\0${policy}\0${windowTitle}`;
}

/**
 * Geometry only chooses placement; a failed lookup means "do not split", never "block is gone".
 * Stderr is captured because a failure here is an expected answer, not a launch error.
 */
function rexSessionGeometry(own: RexBlock): Map<string, RexBlockGeometry> {
	const quiet = { ...OPTIONS, stdio: "pipe" as const };
	try {
		const session = JSON.parse(execFileSync("rex", ["--autostart=false", "session", "inspect", own.sessionId, "--json"], quiet));
		const size = JSON.parse(execFileSync("rex", scopedArgs(own, ["block", "call", "-b", own.blockId, "size"]), quiet));
		return rexLayoutGeometry(session, own, size);
	} catch {
		return new Map();
	}
}

function splitRexBlock(own: RexBlock, anchor: string, direction: "right" | "below", share: number,
	name: string, argv: string[], cwd: string): string {
	const args = scopedArgs(own, ["split", "-b", anchor, "--split", direction, "--ratio", String(share),
		"--focus=false", "--keep-open", "--shell=none", "--label", name, "-c", cwd, "--json"]);
	const result = JSON.parse(execFileSync("rex", [...args, "--", ...argv], OPTIONS));
	const blockId = result?.block_ids?.[0];
	if (!BLOCK.test(blockId ?? "") || blockId === anchor || blockId === own.blockId || result?.anchor_id !== anchor ||
		(result.session_id !== undefined && result.session_id !== own.sessionId)) {
		// Never guess a target or retry a creation with an ambiguous result.
		throw new Error("Rex split returned an invalid child/anchor identity; inspect Rex before retrying");
	}
	return blockId;
}

function openWindowBlock(own: RexBlock, title: string, name: string, argv: string[], cwd: string): PlacedBlock {
	const args = scopedArgs(own, ["window", "new", title, "--focus=false", "--keep-open", "--shell=none",
		"-c", cwd, "--json"]);
	const result = JSON.parse(execFileSync("rex", [...args, "--", ...argv], OPTIONS));
	const blockId = result?.block_ids?.[0];
	if (!BLOCK.test(blockId ?? "") || blockId === own.blockId || !WINDOW.test(result?.window_id ?? "") ||
		(result.session_id !== undefined && result.session_id !== own.sessionId)) {
		throw new Error("Rex window returned an invalid child identity; inspect Rex before retrying");
	}
	try {
		execFileSync("rex", [...scopedArgs(own, ["block", "rename"]), "--", blockId, name], OPTIONS);
	} catch {
		// The child is already running. A missing label is cosmetic; closing would kill the child.
	}
	return { blockId, windowId: result.window_id };
}

/** Create the block where the placement policy puts it: beside the parent, or in this parent's Agents window. */
export function placeRexBlock(own: RexBlock, name: string, argv: string[], cwd: string, placement?: RexPlacementContext): string {
	const policy = resolveRexPlacementPolicy(placement?.policy ?? process.env.PI_SUBAGENT_REX_PLACEMENT);
	if (policy === "window") return openWindowBlock(own, name, name, argv, cwd).blockId;
	if (policy !== "auto") return splitRexBlock(own, own.blockId, policy === "down" ? "below" : "right", 50, name, argv, cwd);

	const windowTitle = placement?.windowTitle ?? "Agents";
	const key = placementGroupKey(own, policy, windowTitle);
	const group = placementGroups.get(key);
	const geometry = rexSessionGeometry(own);
	// A block the user moved to another window is theirs now; never split it again.
	const owned = (group?.blocks ?? []).flatMap((block) => {
		const live = geometry.get(block.blockId);
		return live?.windowId === block.windowId ? [live] : [];
	});
	const parent = owned.length || placement?.ownWindow ? null : (geometry.get(own.blockId) ?? null);
	const plan = planRexAutoPlacement({ parent, owned });
	// Window numbering restarts once every earlier child block is gone.
	let windows = owned.length ? (group?.windows ?? 0) : 0;
	let created: PlacedBlock;
	const anchor = plan.kind === "split" ? [parent, ...owned].find((block) => block?.blockId === plan.anchor) : undefined;
	if (plan.kind === "split" && anchor) {
		created = { blockId: splitRexBlock(own, anchor.blockId, plan.direction, plan.share, name, argv, cwd), windowId: anchor.windowId };
	} else {
		windows += 1;
		created = openWindowBlock(own, windows > 1 ? `${windowTitle} ${windows}` : windowTitle, name, argv, cwd);
	}
	placementGroups.set(key, { blocks: [...owned, created].map(({ blockId, windowId }) => ({ blockId, windowId })), windows });
	return created.blockId;
}
