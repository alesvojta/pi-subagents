import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSubagentDisplayTitle, isSetBlockTitleToolEnabled } from "../agents/titles.ts";
import { requireInsideRex } from "../rex/identity.ts";
import { clearSubagentExitSidecar } from "../session/exit-sidecar.ts";
import { buildPiPromptArgs } from "../session/session-files.ts";
import { getSubagentToolLaunchArgs } from "../tools/policy.ts";
import { SET_BLOCK_TITLE_TOOL_NAME } from "../tools/tool-names.ts";
import type { RunningSubagent, SubagentParamsInput } from "../types.ts";
import { buildAppendSystemInheritancePlan } from "./append-system.ts";
import { CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT } from "./context-boundary.ts";
import { coordinateSubagentLaunch } from "./launch-coordinator.ts";
import { getPiInvocation, resolveRuntimeExecutable } from "./child-command.ts";
import { openChildBlock } from "./child-block.ts";
import { PI_SUBAGENT_TIMEOUT_STARTED_AT } from "../tools/timeout-reminders.ts";
import {
	resolveSubagentNoContextFiles,
	resolveSubagentParentClosePolicy,
	resolveSubagentLaunch,
	resolveSubagentReportContextUsage,
	resolveSubagentTimeoutState,
} from "./policy.ts";
import {
	getApprovalLaunchArgs,
	getFlagsLaunchArgs,
	getPreparedExtensionLaunchArgs,
	getPreparedModel,
	getPreparedRoleBlock,
	getPreparedSessionLaunchArgs,
	getPreparedSkillInjection,
	getPreparedSkillLaunchArgs,
	getPreparedSkillList,
	isPreparedChildSpawningAllowed,
	type SubagentLaunchContext,
} from "./prep.ts";
import { writeSystemPromptArtifact, writeTaskArtifact } from "./prompt-artifacts.ts";
import { expandSubagentTask } from "./task-expansion.ts";
import { traceSubagentLaunch } from "./trace.ts";

export interface InteractiveLaunchRuntime {
	getContextWindow(modelRef: string | undefined): number | undefined;
}

export async function launchInteractiveSubagent(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	runtime: InteractiveLaunchRuntime,
): Promise<RunningSubagent> {
	const id = Math.random().toString(16).slice(2, 10);
	const launch = await coordinateSubagentLaunch(params, ctx, {
		mode: "interactive",
	});
	const { prepared, sessionMode, noSession, directTask } = launch;
	traceSubagentLaunch("interactive.prepared", {
		id,
		name: params.name,
		agent: params.agent,
		sessionMode,
		sessionFile: prepared.subagentSessionFile,
		cwd: prepared.runtimePaths.effectiveCwd,
		model: prepared.effectiveModelRef,
		skills: prepared.effectiveSkills,
		injectSkills: prepared.effectiveInjectSkills,
	});
	resolveRuntimeExecutable(); // Fail before creating a block or writing a private capsule.
	getPiInvocation([]);
	const blockTitle = prepared.sessionTitle ?? params.name;
	const modeHint = prepared.agentDefs?.autoExit
		? "Complete your task autonomously."
		: "Manual lifecycle: the operator must close this foreground block when done. Stay in this block and wait for the operator to interact with you. Do not exit on your own. The operator can interact with you at any time.";
	const summaryInstruction = prepared.agentDefs?.autoExit
		? "Your FINAL assistant message should summarize what you accomplished."
		: "After writing your response, stay in this block for operator interaction. Do not exit. The operator will close the block when finished.";
	const agentType = params.agent ?? params.name;
	const blockTitleInstruction =
		!isSetBlockTitleToolEnabled() || prepared.denySet.has(SET_BLOCK_TITLE_TOOL_NAME)
			? ""
			: `As your FIRST action, set your block title using set_block_title. ` +
				`The title MUST start with [${agentType}] followed by a short description of your current task. ` +
				`Example: "[${agentType}] Analyzing auth module". Keep it concise.`;
	const roleBlock = getPreparedRoleBlock(prepared);
	const expandedTask = await expandSubagentTask(params.task, {
		enabled: prepared.agentDefs?.taskExpansion === "shell",
		cwd: prepared.runtimePaths.effectiveCwd ?? ctx.cwd,
	});
	let fullTask = directTask
		? expandedTask
		: `${roleBlock}\n\n${modeHint}\n\n${blockTitleInstruction}\n\n${expandedTask}\n\n${summaryInstruction}`;
	const skillInjection = getPreparedSkillInjection(prepared);
	if (skillInjection) fullTask = `${skillInjection}\n\n${fullTask}`;

	const piArgs = getPreparedSessionLaunchArgs(prepared);
	const subagentDonePath = join(dirname(dirname(fileURLToPath(import.meta.url))), "tools", "subagent-done.ts");
	for (const arg of getPreparedExtensionLaunchArgs(prepared, subagentDonePath)) {
		piArgs.push(arg);
	}

	const model = getPreparedModel(prepared);
	if (model) piArgs.push("--model", model);
	if (resolveSubagentNoContextFiles(prepared.agentDefs)) {
		piArgs.push("--no-context-files");
	}

	const appendSystemPlan = buildAppendSystemInheritancePlan({
		inheritAppendSystem: launch.launchMetadata.inheritAppendSystem === true,
		systemPromptMode: launch.launchMetadata.systemPromptMode,
		systemPrompt: launch.launchMetadata.systemPrompt,
		boundarySystemPrompt: launch.boundarySystemPrompt ? CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT : undefined,
	});
	for (let i = 0; i < appendSystemPlan.promptArgs.length; i += 2) {
		const flag = appendSystemPlan.promptArgs[i];
		const text = appendSystemPlan.promptArgs[i + 1] ?? "";
		const value = flag === "--system-prompt" ? writeSystemPromptArtifact(params.name, text, ctx) : text;
		piArgs.push(flag, value);
	}
	for (const arg of getApprovalLaunchArgs(prepared.agentDefs, "interactive")) {
		piArgs.push(arg);
	}
	for (const arg of getSubagentToolLaunchArgs(
		prepared.effectiveTools,
		prepared.denySet,
		isPreparedChildSpawningAllowed(prepared),
	)) {
		piArgs.push(arg);
	}
	for (const arg of getPreparedSkillLaunchArgs(prepared)) {
		piArgs.push(arg);
	}
	for (const flag of getFlagsLaunchArgs(prepared.agentDefs?.flags)) {
		piArgs.push(flag);
	}

	const startTime = Date.now();
	requireInsideRex();
	const envVars = {
		...launch.envVars,
		// The child receives the parent's clock, not its own: block startup time
		// belongs to the same deadline the watcher enforces.
		...(prepared.agentDefs?.timeout || prepared.agentDefs?.idleTimeout
			? { [PI_SUBAGENT_TIMEOUT_STARTED_AT]: String(startTime) }
			: {}),
	};

	const taskArg = `@${writeTaskArtifact(params.name, fullTask, ctx)}`;
	const promptArgs = buildPiPromptArgs(getPreparedSkillList(prepared), taskArg, directTask);
	traceSubagentLaunch("interactive.promptArgs", {
		id,
		name: params.name,
		directTask,
		taskArg,
		promptArgs,
	});
	piArgs.push(...promptArgs);

	const { launchEntryCount } = launch;
	clearSubagentExitSidecar(prepared.subagentSessionFile);
	const { block, capsulePath, disposeCapsule } = openChildBlock({
		title: blockTitle,
		piArgs,
		cwd: launch.forcedCwd ?? prepared.runtimePaths.effectiveCwd ?? ctx.cwd,
		env: envVars,
		denyEnv: prepared.agentDefs?.denyEnv,
		placement: { policy: launch.launchMetadata.rexPlacementPolicy },
	});
	traceSubagentLaunch("interactive.block", {
		id,
		name: params.name,
		blockId: block.blockId,
	});
	traceSubagentLaunch("interactive.send", {
		id,
		name: params.name,
		blockId: block.blockId,
		sessionFile: prepared.subagentSessionFile,
		piArgs,
		capsulePath,
		envKeys: Object.keys(envVars).sort(),
	});
	return {
		id,
		name: params.name,
		task: params.task,
		title: getSubagentDisplayTitle(params),
		agent: params.agent,
		mode: "interactive",
		executionState: "running",
		deliveryState: "unawaited",
		parentClosePolicy: resolveSubagentParentClosePolicy(prepared.agentDefs),
		blocking: params.blocking ?? false,
		launch: params.launch ?? resolveSubagentLaunch(prepared.agentDefs),
		autoExit: prepared.agentDefs?.autoExit ?? false,
		noSession,
		reportContextUsage: resolveSubagentReportContextUsage(prepared.agentDefs),
		...resolveSubagentTimeoutState(prepared.agentDefs),
		block,
		startTime,
		sessionFile: prepared.subagentSessionFile,
		launchEntryCount,
		modelContextWindow: runtime.getContextWindow(prepared.effectiveModelRef),
		modelRef: prepared.effectiveModelRef,
		launchMetadata: launch.launchMetadata,
		disposeLaunchCapsule: disposeCapsule,
	};
}
