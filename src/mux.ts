export {
	exitStatusVar,
	getMuxBackend,
	isFishShell,
	isMuxAvailable,
	muxSetupHint,
	requireMuxBackend,
	shellEscape,
} from "./mux/core.ts";
export {
	closeSurface,
	closeSurfaceAsync,
	readScreen,
	readScreenAsync,
	sendCommand,
} from "./mux/io.ts";
export { createRexCommandSurface, requireRexCaller, rexChildTarget, type RexChildTarget } from "./mux/rex.ts";
export { resolveRexPlacementPolicy } from "./mux/rex-placement.ts";
export { consumeSubagentExitSignal, pollForExit } from "./mux/poll.ts";
export { renameCurrentTab } from "./mux/surfaces.ts";
