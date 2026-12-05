import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { defaultMuxRuntimeProbe } from "./runtime-probe.ts";
import { isRexRuntimeAvailable } from "./rex.ts";

export const execFileAsync = promisify(execFile);

export type MuxBackend = "tmux" | "rex";

function hasCommand(command: string): boolean {
	return defaultMuxRuntimeProbe.hasCommand(command);
}

function muxPreference(): MuxBackend | null {
	const pref = (process.env.PI_SUBAGENT_MUX ?? "").trim().toLowerCase();
	if (pref === "tmux" || pref === "rex") {
		return pref;
	}
	return null;
}

function isTmuxRuntimeAvailable(): boolean {
	return !!process.env.TMUX && hasCommand("tmux");
}

export function isTmuxAvailable(): boolean {
	return isTmuxRuntimeAvailable();
}

export function getMuxBackend(): MuxBackend | null {
	const pref = muxPreference();
	if (process.env.PI_SUBAGENT_MUX?.trim() && !pref) return null;
	const rex = ["REX_SESSION", "REX_BLOCK"].some((key) => process.env[key] !== undefined);
	const other = !!process.env.TMUX;
	// Caller identity wins over server availability. Partial or mixed contexts fail closed.
	if (rex && other) return null;
	if (rex) return (!pref || pref === "rex") && isRexRuntimeAvailable(hasCommand) ? "rex" : null;
	if (pref === "rex") return null;
	if (pref === "tmux") return isTmuxRuntimeAvailable() ? "tmux" : null;

	if (isTmuxRuntimeAvailable()) return "tmux";
	return null;
}

export function isMuxAvailable(): boolean {
	return getMuxBackend() !== null;
}

export function muxSetupHint(): string {
	const pref = muxPreference();
	if (pref === "tmux") {
		return "Start pi inside tmux (`tmux new -A -s pi 'pi'`).";
	}
	if (pref === "rex") return "Start pi inside a Rex terminal (it sets REX_BLOCK); do not mix multiplexer identities.";
	return "Start pi inside a Rex terminal (it sets REX_BLOCK) or tmux (`tmux new -A -s pi 'pi'`).";
}

export function requireMuxBackend(): MuxBackend {
	const backend = getMuxBackend();
	if (!backend) {
		throw new Error(`No supported terminal multiplexer found, or caller identity is mixed, incomplete, stale, or conflicts with PI_SUBAGENT_MUX. No backend fallback is allowed. ${muxSetupHint()}`);
	}
	return backend;
}

export function isFishShell(): boolean {
	const shell = process.env.SHELL ?? "";
	return basename(shell) === "fish";
}

export function exitStatusVar(): string {
	return isFishShell() ? "$status" : "$?";
}

export function shellEscape(s: string): string {
	return `'${s.replace(/'/g, "'\\''")}'`;
}

export function tailLines(text: string, lines: number): string {
	const split = text.split("\n");
	if (split.length <= lines) return text;
	return split.slice(-lines).join("\n");
}
