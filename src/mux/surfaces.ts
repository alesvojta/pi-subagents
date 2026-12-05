import { execFileSync } from "node:child_process";
import { renameRexChild } from "./rex.ts";
import { getMuxBackend, requireMuxBackend } from "./core.ts";

const DEFAULT_INTERACTIVE_MIN_COLUMNS = 50;
const DEFAULT_INTERACTIVE_MIN_ROWS = 10;

function positiveNumber(value: unknown): number | undefined {
	const number = typeof value === "number" ? value : Number(value);
	return Number.isFinite(number) && number > 0 ? number : undefined;
}

// ── Surface creation ───────────────────────────────────────────────────────

export async function createSurface(name: string): Promise<string> {
	const backend = getMuxBackend();
	if (backend === "rex") throw new Error("Rex requires native command launch; shell staging is not supported");

	if (backend === "tmux") {
		return createTmuxSurface(name);
	}

	return createSurfaceSplit(name, "right");
}

type TmuxPlacementGeometry = {
	paneColumns: number;
	paneRows: number;
	windowColumns: number;
	windowRows: number;
	windowPanes: number;
};

type TmuxSplitPlan = {
	layout: "even-horizontal" | "even-vertical" | "tiled";
};

function readTmuxPlacementGeometry(pane: string | undefined): TmuxPlacementGeometry | null {
	if (!pane) return null;
	try {
		const output = execFileSync(
			"tmux",
			[
				"display-message",
				"-p",
				"-t",
				pane,
				"#{pane_width} #{pane_height} #{window_width} #{window_height} #{window_panes}",
			],
			{ encoding: "utf8" },
		).trim();
		const [paneColumnsRaw, paneRowsRaw, windowColumnsRaw, windowRowsRaw, windowPanesRaw] = output.split(/\s+/, 5);
		const paneColumns = positiveNumber(paneColumnsRaw);
		const paneRows = positiveNumber(paneRowsRaw);
		const windowColumns = positiveNumber(windowColumnsRaw);
		const windowRows = positiveNumber(windowRowsRaw);
		const windowPanes = positiveNumber(windowPanesRaw);
		return paneColumns && paneRows && windowColumns && windowRows && windowPanes
			? { paneColumns, paneRows, windowColumns, windowRows, windowPanes }
			: null;
	} catch {
		return null;
	}
}

function canFitTmuxTiledLayout(geometry: TmuxPlacementGeometry): boolean {
	const nextPaneCount = geometry.windowPanes + 1;
	for (let rows = 1; rows <= nextPaneCount; rows++) {
		const columns = Math.ceil(nextPaneCount / rows);
		if (
			Math.floor(geometry.windowColumns / columns) >= DEFAULT_INTERACTIVE_MIN_COLUMNS &&
			Math.floor(geometry.windowRows / rows) >= DEFAULT_INTERACTIVE_MIN_ROWS
		) {
			return true;
		}
	}
	return false;
}

function isTmuxPaneUsable(geometry: TmuxPlacementGeometry | null): boolean {
	return (
		!!geometry &&
		geometry.paneColumns >= DEFAULT_INTERACTIVE_MIN_COLUMNS &&
		geometry.paneRows >= DEFAULT_INTERACTIVE_MIN_ROWS
	);
}

function getTmuxSplitPlan(geometry: TmuxPlacementGeometry | null): TmuxSplitPlan | null {
	if (!geometry) return null;
	const nextPaneCount = geometry.windowPanes + 1;
	if (nextPaneCount === 2) {
		if (
			Math.floor(geometry.windowColumns / 2) >= DEFAULT_INTERACTIVE_MIN_COLUMNS &&
			geometry.windowRows >= DEFAULT_INTERACTIVE_MIN_ROWS
		) {
			return { layout: "even-horizontal" };
		}
		if (
			geometry.windowColumns >= DEFAULT_INTERACTIVE_MIN_COLUMNS &&
			Math.floor(geometry.windowRows / 2) >= DEFAULT_INTERACTIVE_MIN_ROWS
		) {
			return { layout: "even-vertical" };
		}
		return null;
	}
	return canFitTmuxTiledLayout(geometry) ? { layout: "tiled" } : null;
}

function createTmuxWindow(name: string): string {
	const args = ["new-window", "-d", "-P", "-F", "#{pane_id}", "-n", name];
	args.push("-c", process.cwd());

	const pane = execFileSync("tmux", args, { encoding: "utf8" }).trim();
	if (!pane.startsWith("%")) {
		throw new Error(`Unexpected tmux new-window output: ${pane}`);
	}

	return pane;
}

function createTmuxSurface(name: string): string {
	const parentPane = process.env.TMUX_PANE;
	const splitPlan = getTmuxSplitPlan(readTmuxPlacementGeometry(parentPane));
	if (splitPlan) {
		const pane = createTmuxSplit(name, "right", parentPane);
		rebalanceTmuxWindow(parentPane, splitPlan.layout);
		if (!isTmuxPaneUsable(readTmuxPlacementGeometry(pane))) {
			moveTmuxPaneToWindow(pane, name);
		}
		return pane;
	}
	return createTmuxWindow(name);
}

function rebalanceTmuxWindow(pane: string | undefined, layout: "even-horizontal" | "even-vertical" | "tiled"): void {
	if (!pane) return;
	try {
		execFileSync("tmux", ["select-layout", "-t", pane, layout], {
			encoding: "utf8",
		});
	} catch {}
}

function moveTmuxPaneToWindow(pane: string, name: string): void {
	try {
		execFileSync("tmux", ["break-pane", "-d", "-t", pane, "-n", name], {
			encoding: "utf8",
		});
	} catch {}
}

function createTmuxSplit(_name: string, direction: "left" | "right" | "up" | "down", fromSurface?: string): string {
	const args = ["split-window", "-d"];
	args.push(direction === "left" || direction === "right" ? "-h" : "-v");
	if (direction === "left" || direction === "up") args.push("-b");
	if (fromSurface) args.push("-t", fromSurface);
	args.push("-P", "-F", "#{pane_id}");

	const pane = execFileSync("tmux", args, { encoding: "utf8" }).trim();
	if (!pane.startsWith("%")) {
		throw new Error(`Unexpected tmux split-window output: ${pane}`);
	}

	return pane;
}

export function createSurfaceSplit(
	name: string,
	direction: "left" | "right" | "up" | "down",
	fromSurface?: string,
): string {
	const backend = requireMuxBackend();
	if (backend === "rex") throw new Error("Rex requires native command launch; pre-created shells are not supported");
	if (backend === "tmux") return createTmuxSplit(name, direction, fromSurface);
	throw new Error("Unsupported mux backend");
}

export function renameCurrentTab(title: string): boolean | void {
	const backend = requireMuxBackend();
	if (backend === "rex") return renameRexChild(title);
	if (backend === "tmux") {
		if (process.env.PI_SUBAGENT_RENAME_TMUX_WINDOW !== "1") return;
		const paneId = process.env.TMUX_PANE;
		if (!paneId) throw new Error("TMUX_PANE not set");
		const windowId = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{window_id}"], {
			encoding: "utf8",
		}).trim();
		execFileSync("tmux", ["rename-window", "-t", windowId, title], {
			encoding: "utf8",
		});
		return;
	}
	throw new Error("Unsupported mux backend");
}

export function renameWorkspace(title: string): void {
	const backend = requireMuxBackend();
	if (backend === "rex") return; // Shared project session is never an agent's task title.
	if (backend === "tmux") {
		if (process.env.PI_SUBAGENT_RENAME_TMUX_SESSION !== "1") return;
		const paneId = process.env.TMUX_PANE;
		if (!paneId) throw new Error("TMUX_PANE not set");
		const sessionId = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{session_id}"], {
			encoding: "utf8",
		}).trim();
		execFileSync("tmux", ["rename-session", "-t", sessionId, title], {
			encoding: "utf8",
		});
		return;
	}
	throw new Error("Unsupported mux backend");
}
