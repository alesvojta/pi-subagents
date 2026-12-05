import { renameRexChild } from "./rex.ts";
import { requireMuxBackend } from "./core.ts";

export function renameCurrentTab(title: string): boolean {
	requireMuxBackend();
	return renameRexChild(title);
}
