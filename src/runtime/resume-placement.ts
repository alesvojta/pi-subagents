import { parseEnvString } from "../launch/env.ts";
import { resolveRexPlacementPolicy } from "../rex/placement.ts";
import type { PersistedSubagentLaunchMetadata } from "../session/session-files.ts";

// A resume prefers the agent's own env value, then the current parent default,
// then the policy persisted at launch. The parent reads placement before the
// child block exists, so these are parent-side exceptions to the child env contract.

export function resolveResumeRexPlacementPolicy(
	launchMetadata: PersistedSubagentLaunchMetadata | undefined,
	parentPolicy: string | undefined,
): ReturnType<typeof resolveRexPlacementPolicy> | undefined {
	const agentPolicy = parseEnvString(launchMetadata?.env).PI_SUBAGENT_REX_PLACEMENT;
	if (agentPolicy !== undefined) return resolveRexPlacementPolicy(agentPolicy);
	if (parentPolicy !== undefined) return resolveRexPlacementPolicy(parentPolicy);
	return launchMetadata?.rexPlacementPolicy;
}
