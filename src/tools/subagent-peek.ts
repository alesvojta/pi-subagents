import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readBlockScreenAsync, tailLines } from "../rex/blocks.ts";
import type { OwnedBlock } from "../rex/identity.ts";
import { findRunningSubagent, findTrackedSubagent } from "../runtime/running-registry.ts";
import { getSubagentBatchStopMetadata, requestSubagentBatchStop, runningSubagents } from "../runtime/state.ts";
import type { RunningSubagent } from "../types.ts";
import { SUBAGENT_KILL_TOOL_NAME, SUBAGENT_PEEK_TOOL_NAME } from "./tool-names.ts";

/**
 * Reads the end of a running child's terminal screen for an occasional progress check.
 * Only children this parent launched (its running registry) are reachable, and a Rex
 * child is always read through its saved `block`, never the focused block.
 *
 * The tool also catches polling: a second peek at the same child in the same
 * agent run, with nothing new or within POLL_WINDOW_MS of the previous one,
 * says so and ends the parent's turn the way an async launch does. The child's
 * result then starts a new turn. The user command never counts as polling.
 */

const PEEK_DEFAULT_LINES = 40;
const PEEK_MAX_LINES = 200;
export const PEEK_MAX_CHARS = 8000;
const POLL_WINDOW_MS = 60_000;
const STILL_RUNNING = "The subagent is still running; its result is delivered automatically when it finishes.";

const PEEK_DESCRIPTION =
	"Read the last lines of a running subagent's terminal screen without waiting for it or interrupting it. " +
	"Use it for an occasional progress check on a long task, not as a substitute for the delivered result.";

/** Rules and frames (box drawing, block elements) carry no transcript text. */
const DECORATION_LINE = /^[\s─-▟]*$/;

type ScreenReader = (block: OwnedBlock, lines: number) => Promise<string>;

const readScreenTail: ScreenReader = async (block, lines) => tailLines(await readBlockScreenAsync(block), lines);

function label(running: Pick<RunningSubagent, "name" | "id">): string {
	return `subagent "${running.name}" (${running.id})`;
}

function clampLines(lines: number | undefined): number {
	if (lines === undefined || !Number.isFinite(lines)) return PEEK_DEFAULT_LINES;
	return Math.min(PEEK_MAX_LINES, Math.max(1, Math.floor(lines)));
}

/** Screen text without terminal controls and decoration rows, as its last `lines` lines and at most PEEK_MAX_CHARS. */
export function cleanPeekScreen(screen: string, lines: number): string {
	const kept: string[] = [];
	for (const raw of stripVTControlCharacters(screen).split("\n")) {
		const line = raw.replace(/\r$/, "").trimEnd();
		if (line && DECORATION_LINE.test(line)) continue;
		if (!line && (kept.length === 0 || kept[kept.length - 1] === "")) continue;
		kept.push(line);
	}
	while (kept.length && kept[kept.length - 1] === "") kept.pop();
	const text = kept.slice(-lines).join("\n");
	return text.length > PEEK_MAX_CHARS ? `…${text.slice(-(PEEK_MAX_CHARS - 1))}` : text;
}

function finishedText(name: string, id: string): string {
	return `The subagent "${name}" (${id}) has already finished; its result is delivered to this session as a message.`;
}

/** What a peek found: `body` is the part that changes while the child works; finished or gone children have none. */
type PeekReading = { text: string; running?: { id: string; name: string; body: string } };

function backgroundReading(running: RunningSubagent): PeekReading {
	const lines: string[] = [];
	if (running.activity) lines.push(`Current activity: ${running.activity}`);
	const latest = running.lastAssistantText?.trim();
	if (latest) lines.push(`Latest assistant text:\n${latest.length > PEEK_MAX_CHARS ? `…${latest.slice(-(PEEK_MAX_CHARS - 1))}` : latest}`);
	const body = lines.join("\n");
	const text =
		`The ${label(running)} runs in the background and has no terminal screen.\n` +
		(body ? `${body}\n` : "") +
		`\n${STILL_RUNNING} Peeking again shows nothing more; end your response unless you have other independent work.`;
	return { text, running: { id: running.id, name: running.name, body } };
}

function isBlockGone(error: unknown, blockId: string): boolean {
	const stderr = String((error as { stderr?: unknown })?.stderr ?? "");
	return stderr.includes(`"${blockId}" not found`);
}

export async function peekSubagent(ref: string, lines?: number, readScreen: ScreenReader = readScreenTail): Promise<string> {
	return (await readPeek(ref, lines, readScreen)).text;
}

async function readPeek(ref: string, lines: number | undefined, readScreen: ScreenReader): Promise<PeekReading> {
	const query = ref.trim();
	// A resumed child is running again under the ID of its cached completion, so running wins.
	const live = findRunningSubagent(query);
	const tracked = live.running ? undefined : findTrackedSubagent(query);
	if (tracked?.cached) return { text: finishedText(tracked.cached.name, tracked.cached.id) };
	const running = live.running;
	if (!running) throw new Error(live.error ?? `No running subagent matches "${query}".`);
	if (running.mode === "background" || !running.block) return backgroundReading(running);

	const count = clampLines(lines);
	const block = running.block;
	let screen: string;
	try {
		// Decoration rows are dropped after the read, so read extra to still return `count` text lines.
		screen = await readScreen(block, Math.min(PEEK_MAX_LINES * 2, count * 2));
	} catch (error) {
		if (!runningSubagents.has(running.id)) return { text: finishedText(running.name, running.id) };
		if (isBlockGone(error, block.blockId)) return { text: `The Rex block of the ${label(running)} is gone.` };
		throw new Error(`Could not read the screen of the ${label(running)}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const text = cleanPeekScreen(screen, count);
	const shown = text ? text.split("\n").length : 0;
	return {
		text: `Last ${shown} screen ${shown === 1 ? "line" : "lines"} of the ${label(running)}:\n\n${text || "(empty screen)"}\n\n${STILL_RUNNING}`,
		running: { id: running.id, name: running.name, body: text },
	};
}

/** The previous tool peek at each child in the current agent run. */
const lastPeeks = new Map<string, { body: string; at: number }>();

/** Forget earlier peeks; called when an agent run ends, so the next run starts clean. */
export function resetPeekHistory(): void {
	lastPeeks.clear();
}

/** A one-way child the model asked about, found among running and finished children. */
function findOneWaySubagent(ref: string): { id: string; name: string } | undefined {
	const query = ref.trim();
	const target = findRunningSubagent(query).running ?? findTrackedSubagent(query).cached;
	return target?.launch === "one-way" ? target : undefined;
}

/**
 * A peek for the model: like peekSubagent, but a repeated peek is answered as
 * polling, and a one-way child is not shown at all, since its result never
 * reaches the model. The user's `/subagents peek` still shows it.
 */
export async function peekSubagentForTool(
	ref: string,
	lines?: number,
	readScreen: ScreenReader = readScreenTail,
	now: () => number = Date.now,
): Promise<{ text: string; polling: boolean }> {
	const oneWay = findOneWaySubagent(ref);
	if (oneWay) {
		return {
			text: `The ${label(oneWay)} was launched one-way; its result never reaches this chat. Continue your own work.`,
			polling: false,
		};
	}
	const reading = await readPeek(ref, lines, readScreen);
	if (!reading.running) return { text: reading.text, polling: false };
	const { id, name, body } = reading.running;
	const at = now();
	const previous = lastPeeks.get(id);
	lastPeeks.set(id, { body, at });
	if (!previous) return { text: reading.text, polling: false };
	const unchanged = previous.body === body;
	if (!unchanged && at - previous.at >= POLL_WINDOW_MS) return { text: reading.text, polling: false };
	const seconds = Math.max(0, Math.round((at - previous.at) / 1000));
	const head = unchanged
		? `Nothing changed for the ${label({ id, name })} since your last peek ${seconds}s ago.`
		: `${reading.text}\n\nYou already peeked at this subagent ${seconds}s ago.`;
	return {
		text:
			`${head}\n\nPeeking again is polling. ${STILL_RUNNING} ` +
			"Its result arrives as a message that starts a new turn. End your response now and wait for it.",
		polling: true,
	};
}

export function registerSubagentPeekTool(pi: ExtensionAPI): void {
	pi.registerTool({
		name: SUBAGENT_PEEK_TOOL_NAME,
		label: "Peek Subagent",
		description: PEEK_DESCRIPTION,
		promptSnippet: PEEK_DESCRIPTION,
		promptGuidelines: [
			`Use ${SUBAGENT_PEEK_TOOL_NAME} only for an occasional progress check, for example when the user asks how a child is doing. Do not call it in a loop or to wait for a child: the child's result is delivered automatically.`,
			`A peek shows unfinished work. Do not take over or redo the child's task because of what you see; let it finish, or stop it with ${SUBAGENT_KILL_TOOL_NAME}.`,
		],
		parameters: Type.Object({
			id: Type.String({ description: "Subagent ID, or its name when exactly one running subagent has it" }),
			lines: Type.Optional(
				Type.Number({ description: `Number of last screen lines (default ${PEEK_DEFAULT_LINES}, max ${PEEK_MAX_LINES})` }),
			),
		}),
		execute: async (_toolCallId, params) => {
			try {
				const { text, polling } = await peekSubagentForTool(params.id, params.lines);
				// Polling ends the turn like an async launch, unless other tools in the batch still need a reply.
				if (polling) requestSubagentBatchStop();
				return {
					content: [{ type: "text" as const, text }],
					details: (polling ? { polling: true } : {}) as Record<string, unknown>,
					...(polling ? getSubagentBatchStopMetadata() : {}),
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text" as const, text: message }], details: { error: message }, isError: true };
			}
		},
	});
}
