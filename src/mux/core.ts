import { basename } from "node:path";
import { defaultMuxRuntimeProbe } from "./runtime-probe.ts";
import { isRexRuntimeAvailable } from "./rex.ts";

export type MuxBackend = "rex";

function hasCommand(command: string): boolean {
	return defaultMuxRuntimeProbe.hasCommand(command);
}

export function getMuxBackend(): MuxBackend | null {
	const pref = (process.env.PI_SUBAGENT_MUX ?? "").trim().toLowerCase();
	if (pref && pref !== "rex") return null;
	const rex = ["REX_SESSION", "REX_BLOCK"].some((key) => process.env[key] !== undefined);
	// Caller identity wins over server availability. Partial or stale contexts fail closed.
	return rex && isRexRuntimeAvailable(hasCommand) ? "rex" : null;
}

export function isMuxAvailable(): boolean {
	return getMuxBackend() !== null;
}

export function muxSetupHint(): string {
	return "Start pi inside a Rex terminal (it sets REX_BLOCK).";
}

export function requireMuxBackend(backend = getMuxBackend()): MuxBackend {
	if (!backend) {
		throw new Error(`No supported terminal multiplexer found, or caller identity is incomplete, stale, or conflicts with PI_SUBAGENT_MUX. No backend fallback is allowed. ${muxSetupHint()}`);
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
