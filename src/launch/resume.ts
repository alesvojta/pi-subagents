import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { getEntries } from "../session/session.ts";
import {
	isResumeMode,
	type PersistedSubagentLaunchMetadata,
	readSubagentLaunchMetadata,
} from "../session/session-files.ts";
import type { LaunchKind, ParentClosePolicy } from "../types.ts";

export type ResumeMode = "interactive" | "background";
type ResumeModeSource = "explicit" | "metadata" | "fallback";

export interface ResumeLaunchMetadata {
	mode: ResumeMode;
	modeSource: ResumeModeSource;
	agent?: string;
	name?: string;
	autoExit?: boolean;
	parentClosePolicy?: ParentClosePolicy;
	launch?: LaunchKind;
}

function isLaunchKind(value: unknown): value is LaunchKind {
	return value === "blocking" || value === "async" || value === "one-way";
}

function normalizeSessionFilePath(file: string): string {
	try {
		return resolve(file);
	} catch {
		return file;
	}
}

function sameSessionFile(left: unknown, right: string): boolean {
	return typeof left === "string" && normalizeSessionFilePath(left) === normalizeSessionFilePath(right);
}

export function getResumeCwd(metadata: PersistedSubagentLaunchMetadata | undefined): string | undefined {
	return metadata?.cwd || undefined;
}

function findLaunchMetadataInValue(
	value: unknown,
	sessionFile: string,
): Omit<ResumeLaunchMetadata, "modeSource"> | null {
	if (!value || typeof value !== "object") return null;
	const stack: unknown[] = [value];
	const seen = new Set<object>();
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current || typeof current !== "object") continue;
		if (seen.has(current)) continue;
		seen.add(current);
		const record = current as Record<string, unknown>;
		if (sameSessionFile(record.sessionFile, sessionFile) && isResumeMode(record.mode)) {
			return {
				mode: record.mode,
				agent: typeof record.agent === "string" ? record.agent : undefined,
				name: typeof record.name === "string" ? record.name : undefined,
				autoExit: typeof record.autoExit === "boolean" ? record.autoExit : undefined,
				parentClosePolicy:
					record.parentClosePolicy === "terminate" || record.parentClosePolicy === "continue"
						? record.parentClosePolicy
						: undefined,
				launch: isLaunchKind(record.launch) ? record.launch : undefined,
			};
		}
		for (const child of Object.values(record)) {
			if (child && typeof child === "object") stack.push(child);
		}
	}
	return null;
}

function getParentSessionFileFromChildSession(sessionFile: string): string | null {
	try {
		for (const entry of getEntries(sessionFile)) {
			const parentSession = (entry as Record<string, unknown>).parentSession;
			if (typeof parentSession === "string" && parentSession) return parentSession;
		}
	} catch {}
	return null;
}

export function resolveResumeLaunchMetadata(sessionFile: string, explicitMode?: ResumeMode): ResumeLaunchMetadata {
	const launchMetadata = readSubagentLaunchMetadata(sessionFile);
	if (launchMetadata) {
		return {
			mode: launchMetadata.mode,
			modeSource: "metadata",
			agent: launchMetadata.agent,
			name: launchMetadata.name,
			autoExit: launchMetadata.autoExit,
			parentClosePolicy: launchMetadata.parentClosePolicy,
			launch: isLaunchKind(launchMetadata.launch) ? launchMetadata.launch : undefined,
		};
	}
	try {
		for (const entry of getEntries(sessionFile)) {
			const direct = findLaunchMetadataInValue(entry, sessionFile);
			if (direct) return { ...direct, modeSource: "metadata" };
		}
	} catch {}

	const parentSession = getParentSessionFileFromChildSession(sessionFile);
	if (parentSession && existsSync(parentSession)) {
		try {
			for (const entry of getEntries(parentSession)) {
				const parentMetadata = findLaunchMetadataInValue(entry, sessionFile);
				if (parentMetadata) return { ...parentMetadata, modeSource: "metadata" };
			}
		} catch {}
	}

	// Persisted launch metadata is authoritative. The explicit mode argument is
	// only a fallback when no metadata can be inferred, matching the
	// subagent_resume tool description.
	if (explicitMode) return { mode: explicitMode, modeSource: "explicit" };
	return { mode: "interactive", modeSource: "fallback" };
}

export function buildResumePiArgs(sessionFile: string, mode: ResumeMode = "background"): string[] {
	return mode === "background" ? ["-p", "--session", sessionFile] : ["--session", sessionFile];
}
