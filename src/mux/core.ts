import { execFile, execFileSync } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { defaultMuxRuntimeProbe } from "./runtime-probe.ts";
import { isRexRuntimeAvailable } from "./rex.ts";

export const execFileAsync = promisify(execFile);

export type MuxBackend = "cmux" | "tmux" | "wezterm" | "rex";

function hasCommand(command: string): boolean {
	return defaultMuxRuntimeProbe.hasCommand(command);
}

function muxPreference(): MuxBackend | null {
	const pref = (process.env.PI_SUBAGENT_MUX ?? "").trim().toLowerCase();
	if (pref === "cmux" || pref === "tmux" || pref === "wezterm" || pref === "rex") {
		return pref;
	}
	return null;
}

function isCmuxRuntimeAvailable(): boolean {
	return !!process.env.CMUX_SOCKET_PATH && hasCommand("cmux");
}

function isTmuxRuntimeAvailable(): boolean {
	return !!process.env.TMUX && hasCommand("tmux");
}

function isWezTermRuntimeAvailable(): boolean {
	return !!process.env.WEZTERM_UNIX_SOCKET && hasCommand("wezterm");
}

export function isCmuxAvailable(): boolean {
	return isCmuxRuntimeAvailable();
}

export function isTmuxAvailable(): boolean {
	return isTmuxRuntimeAvailable();
}

export function getMuxBackend(): MuxBackend | null {
	const pref = muxPreference();
	if (process.env.PI_SUBAGENT_MUX?.trim() && !pref) return null;
	const rex = ["REX_SESSION", "REX_BLOCK"].some((key) => process.env[key] !== undefined);
	const other = !!(process.env.CMUX_SOCKET_PATH || process.env.TMUX || process.env.WEZTERM_UNIX_SOCKET);
	// Caller identity wins over server availability. Partial or mixed contexts fail closed.
	if (rex && other) return null;
	if (rex) return (!pref || pref === "rex") && isRexRuntimeAvailable(hasCommand) ? "rex" : null;
	if (pref === "rex") return null;
	if (pref === "cmux") return isCmuxRuntimeAvailable() ? "cmux" : null;
	if (pref === "tmux") return isTmuxRuntimeAvailable() ? "tmux" : null;
	if (pref === "wezterm") return isWezTermRuntimeAvailable() ? "wezterm" : null;

	if (isCmuxRuntimeAvailable()) return "cmux";
	if (isTmuxRuntimeAvailable()) return "tmux";
	if (isWezTermRuntimeAvailable()) return "wezterm";
	return null;
}

export function isMuxAvailable(): boolean {
	return getMuxBackend() !== null;
}

export function muxSetupHint(): string {
	const pref = muxPreference();
	if (pref === "cmux") return "Start pi inside cmux (`cmux pi`).";
	if (pref === "tmux") {
		return "Start pi inside tmux (`tmux new -A -s pi 'pi'`).";
	}
	if (pref === "wezterm") return "Start pi inside WezTerm.";
	if (pref === "rex") return "Start pi inside a Rex terminal (it sets REX_BLOCK); do not mix multiplexer identities.";
	return "Start pi inside a Rex terminal (it sets REX_BLOCK), cmux (`cmux pi`), tmux (`tmux new -A -s pi 'pi'`), or WezTerm.";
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
