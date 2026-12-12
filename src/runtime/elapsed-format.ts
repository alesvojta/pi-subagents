/**
 * Elapsed-time formatting shared by every place that shows how long a
 * sub-agent ran. Past one minute all of them read `1m 5s`.
 *
 * - `formatElapsed` is for static text (messages to the parent, result
 *   cards): whole seconds, `7s`.
 * - `formatLiveElapsed` / `formatLiveElapsedSince` are for displays that
 *   redraw while the agent runs (widget, /subagents panel): tenths under a
 *   minute, `7.4s`, so the counter visibly moves.
 */

function formatMinutes(wholeSeconds: number): string {
	return `${Math.floor(wholeSeconds / 60)}m ${wholeSeconds % 60}s`;
}

export function formatElapsed(seconds: number): string {
	const whole = Math.round(Math.max(0, seconds));
	return whole < 60 ? `${whole}s` : formatMinutes(whole);
}

export function formatLiveElapsed(seconds: number): string {
	// Floor to tenths so 59.96s never renders as "60.0s" before switching to minutes.
	const tenths = Math.floor(Math.max(0, seconds) * 10) / 10;
	return tenths < 60 ? `${tenths.toFixed(1)}s` : formatMinutes(Math.floor(tenths));
}

export function formatLiveElapsedSince(startTime: number, now = Date.now()): string {
	return formatLiveElapsed((now - startTime) / 1000);
}
