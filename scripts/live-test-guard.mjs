import process from "node:process";

/**
 * The model for live tests. Model refs are per-user Pi config, so there is no
 * default: an unset PI_SUBAGENT_LIVE_MODEL fails before any Pi process starts.
 * Call it where the model is needed, never at import time.
 */
export function requireLiveTestModel() {
	const model = process.env.PI_SUBAGENT_LIVE_MODEL?.trim();
	if (!model) throw new Error("PI_SUBAGENT_LIVE_MODEL must be set to run live tests (provider/model[:thinking] from your Pi config)");
	return model;
}
