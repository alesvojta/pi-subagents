import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AgentDefaults } from "../agents/definitions.ts";
import { assertModelAllowed, invalidThinkingLevelMessage, splitModelRef } from "../agents/model-refs.ts";
import { buildSubagentSessionTitle } from "../agents/titles.ts";
import { generateSubagentSessionFile, type ResumeMode } from "../session/session-files.ts";
import { addToolModeDeniedNames, resolveDenyTools } from "../tools/policy.ts";
import type { SubagentParamsInput } from "../types.ts";
import { resolveConfiguredExtensionSources } from "./extensions.ts";
import { resolveSubagentExtensions, resolveSubagentNoSession } from "./policy.ts";
import { type ResolvedSubagentRuntimePaths, resolveSubagentRuntimePaths } from "./runtime-paths.ts";
import { buildSkillLaunchPlan, type SkillLaunchPlan } from "./skills.ts";

export interface ModelRegistryLike {
	getAvailable(): Array<{
		provider: string;
		id: string;
		reasoning?: boolean;
		thinkingLevelMap?: Record<string, string | null | undefined>;
	}>;
}

interface ChildCapabilityPlan {
	tools?: string;
	skills?: string;
	injectSkills?: string;
	extensions?: string[];
	denySet: Set<string>;
	skillLaunchPlan: SkillLaunchPlan;
}

export interface ChildLaunchPlan {
	agentDefs: AgentDefaults | null;
	effectiveModel?: string;
	effectiveThinking?: string;
	effectiveModelRef?: string;
	runtimePaths: ResolvedSubagentRuntimePaths;
	subagentSessionFile: string;
	sessionTitle?: string;
	capability: ChildCapabilityPlan;
}

export interface ChildLaunchPlanOptions {
	params: SubagentParamsInput;
	agentDefs: AgentDefaults | null;
	parentCwd: string;
	parentSessionDir: string;
	modelRegistry?: ModelRegistryLike;
	parentModelRef?: string;
	parentThinking?: string;
	mode?: ResumeMode;
}

export function splitModelRefThinking(
	model: string | undefined,
	fallbackThinking: string | undefined,
): {
	model: string | undefined;
	thinking: string | undefined;
	explicitThinking: boolean;
} {
	if (!model) return { model, thinking: fallbackThinking, explicitThinking: false };
	const split = splitModelRef(model);
	return split.thinking === undefined
		? { model, thinking: fallbackThinking, explicitThinking: false }
		: { model: split.model, thinking: split.thinking, explicitThinking: true };
}

/**
 * Normalize model and thinking into a safe model ref.
 *
 * Handles two edge cases:
 * 1. When the model string already carries a `:thinking` suffix and an
 *    explicit thinking level is also set, strip the embedded suffix.
 * 2. When no model is available at all, suppress both thinking and modelRef.
 */
export function normalizeModelRef(
	model: string | undefined,
	thinking: string | undefined,
): {
	effectiveModel: string | undefined;
	effectiveThinking: string | undefined;
	effectiveModelRef: string | undefined;
} {
	if (!model) {
		return {
			effectiveModel: undefined,
			effectiveThinking: undefined,
			effectiveModelRef: undefined,
		};
	}
	let baseModel = model;
	if (thinking) baseModel = splitModelRef(model).model;
	const ref = thinking ? `${baseModel}:${thinking}` : baseModel;
	return {
		effectiveModel: baseModel,
		effectiveThinking: thinking,
		effectiveModelRef: ref,
	};
}

/**
 * Reject an explicit thinking value that is not a Pi thinking level. When the
 * value completes a known model id (`x/y` + `free` → `x/y:free`), the caller
 * most likely split the model id, so point it back to the whole id.
 */
function assertThinkingLevel(
	model: string,
	thinking: string,
	available: ReturnType<ModelRegistryLike["getAvailable"]>,
): void {
	const invalid = invalidThinkingLevelMessage(thinking);
	if (!invalid) return;
	const joined = `${model}:${thinking}`;
	const match = available.find((candidate) =>
		joined.includes("/") ? `${candidate.provider}/${candidate.id}` === joined : candidate.id === joined,
	);
	if (match) {
		throw new Error(
			`Thinking level '${thinking}' is not a Pi thinking level, but model '${joined}' exists. ` +
				`Pass '${joined}' as model and put only a thinking level in thinking, or leave thinking unset.`,
		);
	}
	throw new Error(invalid);
}

type AvailableModel = ReturnType<ModelRegistryLike["getAvailable"]>[number];

/**
 * Pick one candidate for a model the user named loosely. A single match wins;
 * several matches are narrowed to the parent's provider, otherwise the caller
 * gets the full refs to choose from instead of having to search for them.
 */
function pickModelMatch(model: string, matches: AvailableModel[], parentModelRef: string | undefined): string {
	const refs = matches.map((candidate) => `${candidate.provider}/${candidate.id}`);
	if (refs.length === 1) return refs[0] as string;
	const parentProvider = parentModelRef?.split("/")[0];
	const parentProviderMatches = matches.filter((candidate) => candidate.provider === parentProvider);
	if (parentProviderMatches.length === 1) {
		const only = parentProviderMatches[0] as AvailableModel;
		return `${only.provider}/${only.id}`;
	}
	throw new Error(`Ambiguous model override '${model}'. Use one of: ${refs.join(", ")}.`);
}

/**
 * Turn a model the user named into a full `provider/id` ref. Accepts the full
 * ref, a bare id (`glm-5.1`), and the id without a vendor prefix that providers
 * such as OpenRouter put in their ids (`gpt-6-luna` or `openai/gpt-6-luna` for
 * `openrouter/openai/gpt-6-luna`), so the model never has to search for the
 * exact id.
 */
function findAvailableModelRef(model: string, available: AvailableModel[], parentModelRef: string | undefined): string {
	const exact = available.find((candidate) => `${candidate.provider}/${candidate.id}` === model);
	if (exact) return model;
	const byId = available.filter((candidate) => candidate.id === model);
	if (byId.length > 0) return pickModelMatch(model, byId, parentModelRef);
	const byIdSuffix = available.filter((candidate) => candidate.id.endsWith(`/${model}`));
	if (byIdSuffix.length > 0) return pickModelMatch(model, byIdSuffix, parentModelRef);
	throw new Error(`Unknown model override '${model}'.`);
}

export function resolveAvailableModelRef(
	model: string | undefined,
	thinking: string | undefined,
	explicitThinking: boolean,
	modelRegistry: ModelRegistryLike | undefined,
	parentModelRef?: string,
): { model: string | undefined; thinking: string | undefined } {
	if (!model || !modelRegistry) return { model, thinking };
	const available = modelRegistry.getAvailable();
	if (available.length === 0) return { model, thinking };
	if (thinking && explicitThinking) assertThinkingLevel(model, thinking, available);
	const resolved = findAvailableModelRef(model, available, parentModelRef);
	const match = available.find((candidate) => `${candidate.provider}/${candidate.id}` === resolved);
	if (thinking && match) {
		const supported = getSupportedThinkingLevels({
			...match,
			reasoning: match.reasoning !== false,
		} as Parameters<typeof getSupportedThinkingLevels>[0]) as string[];
		if (!supported.includes(thinking)) {
			if (!explicitThinking) return { model: resolved, thinking: undefined };
			throw new Error(
				`Model '${resolved}' does not support thinking level '${thinking}'. ` +
					`Supported levels: ${supported.join(", ")}.`,
			);
		}
	}
	return { model: resolved, thinking };
}

export async function buildChildLaunchPlan(options: ChildLaunchPlanOptions): Promise<ChildLaunchPlan> {
	const { params, agentDefs, parentCwd, parentSessionDir } = options;
	const hasAllowedModels = !!agentDefs?.allowedModels?.trim();
	const resolveRef = (
		model: string | undefined,
		fallbackThinking: string | undefined,
		opts: { resolveAlways: boolean; explicitThinking: boolean },
	): {
		effectiveModel?: string;
		effectiveThinking?: string;
		effectiveModelRef?: string;
	} => {
		const split = splitModelRefThinking(model, fallbackThinking);
		const explicit = split.explicitThinking || opts.explicitThinking;
		// Resolve a bare id (no provider) through the registry only when this is a
		// launch override or when this agent opts into allowed-models; otherwise
		// pass it through untouched so agents without the feature keep Pi's native
		// model resolution.
		const shouldResolve = !!split.model && (opts.resolveAlways || (hasAllowedModels && !split.model.includes("/")));
		const available = shouldResolve
			? resolveAvailableModelRef(split.model, split.thinking, explicit, options.modelRegistry, options.parentModelRef)
			: split;
		return normalizeModelRef(available.model, available.thinking);
	};

	const requestedModel = params.model ?? agentDefs?.model ?? options.parentModelRef;
	const { effectiveModel, effectiveThinking, effectiveModelRef } = resolveRef(
		requestedModel,
		params.thinking ?? agentDefs?.thinking ?? options.parentThinking,
		{
			resolveAlways: params.model != null,
			explicitThinking: params.thinking != null,
		},
	);
	if (hasAllowedModels) {
		const defaultModelRef = resolveRef(
			agentDefs?.model ?? options.parentModelRef,
			agentDefs?.thinking ?? options.parentThinking,
			{ resolveAlways: false, explicitThinking: false },
		).effectiveModelRef;
		assertModelAllowed(
			effectiveModelRef,
			agentDefs?.allowedModels,
			params.agent,
			defaultModelRef ? [defaultModelRef] : [],
		);
	}

	const runtimePaths = resolveSubagentRuntimePaths(params, agentDefs, parentCwd, parentSessionDir);
	const subagentSessionFile = generateSubagentSessionFile(
		resolveSubagentNoSession(agentDefs) ? join(tmpdir(), "pi-subagents", "sessions") : runtimePaths.sessionDir,
	);
	const tools = params.tools ?? agentDefs?.tools;
	const skills = params.skills ?? agentDefs?.skills;
	const injectSkills = agentDefs?.injectSkills;
	const extensionSources = resolveSubagentExtensions(agentDefs);
	const extensions = resolveConfiguredExtensionSources(extensionSources, {
		cwd: runtimePaths.effectiveCwd ?? parentCwd,
		agentDir: runtimePaths.effectiveAgentConfigDir,
		agentDefs,
		mode: options.mode ?? "background",
	});
	const denySet = addToolModeDeniedNames(resolveDenyTools(agentDefs), tools);
	const skillLaunchPlan = await buildSkillLaunchPlan(
		skills,
		injectSkills,
		runtimePaths.effectiveCwd ?? parentCwd,
		runtimePaths.effectiveAgentConfigDir,
		extensions,
	);

	return {
		agentDefs,
		effectiveModel,
		effectiveThinking,
		effectiveModelRef,
		runtimePaths,
		subagentSessionFile,
		sessionTitle: buildSubagentSessionTitle(params),
		capability: {
			tools,
			skills,
			injectSkills,
			extensions,
			denySet,
			skillLaunchPlan,
		},
	};
}
