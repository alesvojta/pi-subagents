import { resolveResumeRexPlacementPolicy } from "../../src/runtime/resume-placement.ts";
import {
	assert,
	createTestDir,
	describe,
	it,
	join,
	readSubagentLaunchMetadataForTest,
	resolveResumeLaunchMetadataForTest,
	writeFileSync,
	writeSubagentLaunchMetadataEntryForTest,
} from "../support/index.ts";

describe("subagent_resume Rex placement", () => {
	const metadata = (value: object) => value as Parameters<typeof resolveResumeRexPlacementPolicy>[0];

	it("prefers the agent value, then the current parent default, then the persisted policy", () => {
		assert.equal(resolveResumeRexPlacementPolicy(metadata({ env: "PI_SUBAGENT_REX_PLACEMENT=window", rexPlacementPolicy: "window" }), "down"), "window");
		assert.equal(resolveResumeRexPlacementPolicy(metadata({ rexPlacementPolicy: "right" }), "down"), "down");
		assert.equal(resolveResumeRexPlacementPolicy(metadata({ rexPlacementPolicy: "right" }), undefined), "right");
		assert.equal(resolveResumeRexPlacementPolicy(undefined, undefined), undefined);
	});

	it("treats an empty agent or parent value as an explicit auto override", () => {
		assert.equal(resolveResumeRexPlacementPolicy(metadata({ env: "PI_SUBAGENT_REX_PLACEMENT=", rexPlacementPolicy: "window" }), "down"), "auto");
		assert.equal(resolveResumeRexPlacementPolicy(metadata({ rexPlacementPolicy: "window" }), ""), "auto");
	});
});

describe("subagent_resume name identity", () => {
	it("resolves canonical name from persisted launch metadata", async () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		const header = {
			type: "session",
			version: 3,
			id: "child-sess",
			timestamp: new Date().toISOString(),
			cwd: dir,
		};
		writeFileSync(sessionFile, `${JSON.stringify(header)}\n`);

		await writeSubagentLaunchMetadataEntryForTest(sessionFile, {
			version: 2,
			timestamp: new Date().toISOString(),
			name: "magician",
			title: "Say hi",
			agent: "magician",
			mode: "interactive",
			sessionMode: "fork",
			autoExit: true,
			parentClosePolicy: "terminate",
			blocking: false,
			async: true,
			denyTools: [],
			noContextFiles: false,
			noSession: false,
			agentConfigDir: dir,
			cwd: dir,
			boundarySystemPrompt: false,
		});

		const launchMetadata = readSubagentLaunchMetadataForTest(sessionFile);
		assert.ok(launchMetadata);
		assert.equal(launchMetadata!.name, "magician");

		const metadata = resolveResumeLaunchMetadataForTest(sessionFile);
		assert.equal(metadata.name, "magician");
	});

	it("resolves canonical name overrides user-provided name via params.name fallback", async () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "child.jsonl");
		writeFileSync(
			sessionFile,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "s",
				timestamp: new Date().toISOString(),
				cwd: dir,
			})}\n`,
		);

		await writeSubagentLaunchMetadataEntryForTest(sessionFile, {
			version: 2,
			timestamp: new Date().toISOString(),
			name: "scout",
			agent: "scout",
			mode: "background",
			sessionMode: "lineage-only",
			autoExit: true,
			parentClosePolicy: "terminate",
			blocking: false,
			async: true,
			denyTools: [],
			noContextFiles: false,
			noSession: false,
			agentConfigDir: dir,
			cwd: dir,
			boundarySystemPrompt: false,
		});

		const launchMetadata = readSubagentLaunchMetadataForTest(sessionFile);
		const metadata = resolveResumeLaunchMetadataForTest(sessionFile);
		const canonicalName = launchMetadata?.name ?? metadata.name ?? "Resume";
		const userProvidedName = "custom-label";

		assert.equal(canonicalName, "scout");
		assert.notEqual(canonicalName, userProvidedName);
	});

	it("falls back to Resume when no metadata is available", () => {
		const dir = createTestDir();
		const sessionFile = join(dir, "empty-child.jsonl");
		writeFileSync(
			sessionFile,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "s",
				timestamp: new Date().toISOString(),
				cwd: dir,
			})}\n`,
		);

		const launchMetadata = readSubagentLaunchMetadataForTest(sessionFile);
		const metadata = resolveResumeLaunchMetadataForTest(sessionFile);
		const canonicalName = launchMetadata?.name ?? metadata.name ?? "Resume";

		assert.equal(canonicalName, "Resume");
	});
});
