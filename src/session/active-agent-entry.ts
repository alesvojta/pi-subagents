import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Session custom entry that names the agent a session runs as. The name is a
 * cross-extension convention: `@gotgenes/pi-permission-system` reads the latest
 * one to label a child's forwarded permission prompt and to apply its
 * per-agent rules (`auto-approve on agent <name>`, agent policies).
 */
export const ACTIVE_AGENT_ENTRY = "active_agent";

interface SessionEntryView {
	type: string;
	customType?: string;
	data?: unknown;
}

/** The agent name a child launch exported, preferring the definition name over the instance handle. */
export function resolveChildAgentName(env: Readonly<Record<string, string | undefined>>): string | null {
	return env.PI_SUBAGENT_AGENT?.trim() || env.PI_SUBAGENT_NAME?.trim() || null;
}

function latestActiveAgentName(entries: readonly SessionEntryView[]): string | null {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom" || entry.customType !== ACTIVE_AGENT_ENTRY) continue;
		const name = (entry.data as { name?: unknown } | undefined)?.name;
		return typeof name === "string" ? name.trim() || null : null;
	}
	return null;
}

/**
 * Record which agent this child session runs as. The child writes it itself:
 * an entry the parent appended to the file would miss a child that already
 * loaded its session. Skips a session that already names the same agent, so a
 * resume or reload does not stack duplicates, but re-records over a forked
 * parent's name.
 */
export function recordActiveAgent(
	pi: Pick<ExtensionAPI, "appendEntry">,
	sessionManager: { getEntries?(): readonly SessionEntryView[] },
	env: Readonly<Record<string, string | undefined>> = process.env,
): void {
	const name = resolveChildAgentName(env);
	if (!name) return;
	if (latestActiveAgentName(sessionManager.getEntries?.() ?? []) === name) return;
	pi.appendEntry(ACTIVE_AGENT_ENTRY, { name });
}
