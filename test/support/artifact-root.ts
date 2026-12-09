import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Process-wide artifact storage redirection for the test suite: without
// PI_ARTIFACT_PROJECT_ROOT, launches and resumes write task artifacts under
// the real ~/.pi/history. env.ts imports this module before it snapshots the
// tracked environment, so restoreTrackedEnv() puts this temp root back after
// every test, including tests that set or delete the variable themselves.
// The root is removed when the test process exits.
if (!process.env.PI_ARTIFACT_PROJECT_ROOT) {
	const artifactRoot = mkdtempSync(join(tmpdir(), "pi-subagents-test-artifacts-"));
	process.env.PI_ARTIFACT_PROJECT_ROOT = artifactRoot;
	process.on("exit", () => {
		try {
			rmSync(artifactRoot, { recursive: true, force: true });
		} catch {
			// Best effort; leftovers stay in the system tmpdir.
		}
	});
}
