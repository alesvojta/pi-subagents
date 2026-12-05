import { requireMuxBackend, tailLines } from "./core.ts";
import { closeRexSurface, readRexScreen, readRexScreenAsync, sendRexCommand, type RexChildTarget } from "./rex.ts";

export function sendCommand(surface: string, command: string, rexTarget?: RexChildTarget): void {
	if (rexTarget) return sendRexCommand(surface, command, rexTarget);
	requireMuxBackend();
	return sendRexCommand(surface, command);
}

export function readScreen(surface: string, lines = 50, rexTarget?: RexChildTarget): string {
	if (rexTarget) return tailLines(readRexScreen(surface, rexTarget), lines);
	requireMuxBackend();
	return tailLines(readRexScreen(surface), lines);
}

export async function readScreenAsync(surface: string, lines = 50, rexTarget?: RexChildTarget): Promise<string> {
	if (rexTarget) return tailLines(await readRexScreenAsync(surface, rexTarget), lines);
	requireMuxBackend();
	return tailLines(await readRexScreenAsync(surface), lines);
}

export async function closeSurfaceAsync(surface: string, rexTarget?: RexChildTarget): Promise<void> {
	if (rexTarget) return closeRexSurface(surface, rexTarget);
	closeSurface(surface);
}

export function closeSurface(surface: string, rexTarget?: RexChildTarget): void {
	if (rexTarget) return closeRexSurface(surface, rexTarget);
	requireMuxBackend();
	return closeRexSurface(surface);
}
