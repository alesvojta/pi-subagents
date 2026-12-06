import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isSetBlockTitleToolEnabled } from "../agents/titles.ts";
import { renameRexChild } from "../rex/blocks.ts";
import { isInsideRex, REX_SETUP_HINT } from "../rex/identity.ts";
import { asSubagentToolResult } from "../runtime/state.ts";
import { SET_BLOCK_TITLE_TOOL_NAME } from "./tool-names.ts";

const SET_BLOCK_TITLE_DESCRIPTION =
	"Update the title of your Rex block. Use to show progress during multi-phase workflows (e.g. setup, executing todos, reviewing). Keep titles short and informative.";

/**
 * Whether the optional set_block_title tool should be registered for the given
 * denied-tool set. Gated on the PI_SUBAGENT_ENABLE_SET_BLOCK_TITLE opt-in and on
 * the tool not being denied. Shared by the parent extension and the mandatory
 * child extension so the child-side protocol tool contract actually holds even
 * under `extensions: none`.
 */
export function shouldRegisterSetBlockTitleTool(deniedTools: ReadonlySet<string>): boolean {
	return isSetBlockTitleToolEnabled() && !deniedTools.has(SET_BLOCK_TITLE_TOOL_NAME);
}

/**
 * Register the optional set_block_title tool. Self-contained: it reads the
 * opt-in env var, checks that Pi runs inside Rex, and renames the child's own block.
 * Safe to call from both parent and child (mandatory)
 * extension entry points.
 */
export function registerSetBlockTitleTool(pi: ExtensionAPI): void {
	if (!isSetBlockTitleToolEnabled()) return;
	pi.registerTool({
		name: SET_BLOCK_TITLE_TOOL_NAME,
		label: "Set Block Title",
		description: SET_BLOCK_TITLE_DESCRIPTION,
		promptSnippet: SET_BLOCK_TITLE_DESCRIPTION,
		parameters: Type.Object({
			title: Type.String({
				description: "New block title",
			}),
		}),
		execute: async (_toolCallId, params) => {
			if (!isInsideRex()) {
				return asSubagentToolResult({
					content: [
						{
							type: "text" as const,
							text: `Rex is not available. ${REX_SETUP_HINT}`,
						},
					],
					details: { error: "rex not available" },
				});
			}
			try {
				const changed = renameRexChild(params.title);
				if (changed === false) {
					return asSubagentToolResult({
						content: [{ type: "text" as const, text: "Title unchanged: preserving a manual title or a block not owned by this child." }],
						details: { changed: false },
					});
				}
				return asSubagentToolResult({
					content: [{ type: "text" as const, text: `Title set to: ${params.title}` }],
					details: { title: params.title },
				});
			} catch (err: unknown) {
				const errorMessage = err instanceof Error ? err.message : String(err);
				return asSubagentToolResult({
					content: [
						{
							type: "text" as const,
							text: `Failed to set title: ${errorMessage}`,
						},
					],
					details: { error: errorMessage },
				});
			}
		},
	});
}
