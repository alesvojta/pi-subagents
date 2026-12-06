import { openBlock } from "../rex/blocks.ts";
import {
	type OwnedBlock,
	ownedBlock,
	requireOwnRexBlock,
} from "../rex/identity.ts";
import type { RexPlacementContext } from "../rex/placement.ts";
import { writeLaunchCapsule } from "./env-capsule.ts";

export interface ChildBlockInput {
	/** Block title. The child also gets it as PI_SUBAGENT_INITIAL_TITLE. */
	title: string;
	/** Raw pi argv; it travels in the capsule, never in the block argv. */
	piArgs: string[];
	/** Working directory of the block and of the child. */
	cwd: string;
	/** Controlled launch overrides: frontmatter `env:` plus PI_* control vars. */
	env: Record<string, string>;
	/** Agent frontmatter `deny-env` spec; unioned with PI_SUBAGENT_ENV_DENY. */
	denyEnv?: string;
	placement?: RexPlacementContext;
	/**
	 * Rex session saved in the child's launch metadata (resume and wrap-up; launch has none).
	 * When the parent's own block is in another Rex session, opening fails with `mismatchError`
	 * before anything is written.
	 */
	savedRexSession?: { sessionId?: string; mismatchError: string };
}

export interface ChildBlock {
	block: OwnedBlock;
	capsulePath: string;
	/**
	 * Idempotent capsule cleanup. Keep it on RunningSubagent until the child consumes
	 * the capsule or finishes.
	 */
	disposeCapsule: () => void;
}

/**
 * Open the Rex block of an interactive child: launch, resume, and timeout wrap-up all come here.
 * The capsule is deleted when opening fails; a block that opened is closed by the code that asked for it.
 */
export function openChildBlock(input: ChildBlockInput): ChildBlock {
	const parentBlock = requireOwnRexBlock();
	const saved = input.savedRexSession;
	if (saved?.sessionId && saved.sessionId !== parentBlock.sessionId)
		throw new Error(saved.mismatchError);
	const { argv, capsulePath, dispose } = writeLaunchCapsule({
		cwd: input.cwd,
		piArgs: input.piArgs,
		envOverrides: { ...input.env, PI_SUBAGENT_INITIAL_TITLE: input.title },
		denyEnv: input.denyEnv,
		parentBlock,
	});
	try {
		const blockId = openBlock(input.title, argv, input.cwd, input.placement);
		return {
			block: ownedBlock(parentBlock, blockId),
			capsulePath,
			disposeCapsule: dispose,
		};
	} catch (error) {
		// The block never started the runner, so nothing will consume the
		// capsule. Delete it rather than leaving credentials on disk.
		dispose();
		throw error;
	}
}
