import { defaultMuxRuntimeProbe } from "./runtime-probe.ts";
import { isRexRuntimeAvailable } from "./rex.ts";

export type MuxBackend = "rex";

function hasCommand(command: string): boolean {
	return defaultMuxRuntimeProbe.hasCommand(command);
}

export function getMuxBackend(): MuxBackend | null {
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
		throw new Error(`Pi is not running inside Rex, or its Rex caller identity is incomplete or stale. No backend fallback is allowed. ${muxSetupHint()}`);
	}
	return backend;
}

export function tailLines(text: string, lines: number): string {
	const split = text.split("\n");
	if (split.length <= lines) return text;
	return split.slice(-lines).join("\n");
}
