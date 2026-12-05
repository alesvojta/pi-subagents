import { execFileSync } from "node:child_process";
import { execFileAsync, requireMuxBackend, tailLines } from "./core.ts";
import { closeRexSurface, readRexScreen, readRexScreenAsync, sendRexCommand, type RexChildTarget } from "./rex.ts";

export function sendCommand(surface: string, command: string, rexTarget?: RexChildTarget): void {
	if (rexTarget) return sendRexCommand(surface, command, rexTarget);
	const backend = requireMuxBackend();
	if (backend === "rex") return sendRexCommand(surface, command);
	if (backend === "tmux") {
		if (command.length > 0) {
			execFileSync("tmux", ["send-keys", "-t", surface, "-l", command], {
				encoding: "utf8",
			});
			execFileSync("tmux", ["send-keys", "-t", surface, "Enter"], {
				encoding: "utf8",
			});
			return;
		}
		execFileSync("tmux", ["send-keys", "-t", surface, "C-m"], {
			encoding: "utf8",
		});
		execFileSync("tmux", ["send-keys", "-t", surface, "Enter"], {
			encoding: "utf8",
		});
		return;
	}
	throw new Error("Unsupported mux backend");
}

export function sendShellCommand(surface: string, command: string): void {
	const backend = requireMuxBackend();
	if (backend === "rex") throw new Error("Rex children must use native argv launch, not shell input");
	sendCommand(surface, command);
}

export function readScreen(surface: string, lines = 50, rexTarget?: RexChildTarget): string {
	if (rexTarget) return tailLines(readRexScreen(surface, rexTarget), lines);
	const backend = requireMuxBackend();
	if (backend === "rex") return tailLines(readRexScreen(surface), lines);
	if (backend === "tmux") {
		return execFileSync("tmux", ["capture-pane", "-p", "-t", surface, "-S", `-${Math.max(1, lines)}`], {
			encoding: "utf8",
		});
	}
	throw new Error("Unsupported mux backend");
}

export async function readScreenAsync(surface: string, lines = 50, rexTarget?: RexChildTarget): Promise<string> {
	if (rexTarget) return tailLines(await readRexScreenAsync(surface, rexTarget), lines);
	const backend = requireMuxBackend();
	if (backend === "rex") return tailLines(await readRexScreenAsync(surface), lines);
	if (backend === "tmux") {
		const { stdout } = await execFileAsync(
			"tmux",
			["capture-pane", "-p", "-t", surface, "-S", `-${Math.max(1, lines)}`],
			{ encoding: "utf8" },
		);
		return stdout;
	}
	throw new Error("Unsupported mux backend");
}

export async function closeSurfaceAsync(surface: string, rexTarget?: RexChildTarget): Promise<void> {
	if (rexTarget) return closeRexSurface(surface, rexTarget);
	closeSurface(surface);
}

export function closeSurface(surface: string, rexTarget?: RexChildTarget): void {
	if (rexTarget) return closeRexSurface(surface, rexTarget);
	const backend = requireMuxBackend();
	if (backend === "rex") return closeRexSurface(surface);
	if (backend === "tmux") {
		execFileSync("tmux", ["kill-pane", "-t", surface], { encoding: "utf8" });
		return;
	}
	throw new Error("Unsupported mux backend");
}
