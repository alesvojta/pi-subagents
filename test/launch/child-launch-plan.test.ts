import { buildChildLaunchPlan, resolveAvailableModelRef } from "../../src/launch/child-launch-plan.ts";
import { assert, createTestDir, describe, it, join, mkdirSync, writeFileSync } from "../support/index.ts";

/**
 * The child launch plan is the foundation seam for agent definition and launch
 * parameter resolution. Callers should not need to re-learn child capability,
 * model, cwd, and session path rules in separate modules.
 */
describe("child launch plan", () => {
	it("resolves model, runtime paths, and child capability facts in one place", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");

		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
				model: "provider/override:high",
				cwd: "launch-cwd",
			},
			agentDefs: {
				model: "provider/default",
				thinking: "low",
				tools: "read,bash",
				skills: "none",
				extensions: "none",
				denyTools: "bash",
				spawning: false,
				cwd: "agent-cwd",
				cwdBase: cwd,
			},
			parentCwd: cwd,
			parentSessionDir,
			parentModelRef: "provider/parent",
			parentThinking: "medium",
			modelRegistry: {
				getAvailable: () => [
					{
						provider: "provider",
						id: "override",
						thinkingLevelMap: { high: "high" },
					},
				],
			},
		});

		assert.equal(plan.effectiveModel, "provider/override");
		assert.equal(plan.effectiveThinking, "high");
		assert.equal(plan.effectiveModelRef, "provider/override:high");
		assert.equal(plan.runtimePaths.effectiveCwd, join(cwd, "launch-cwd"));
		assert.equal(plan.runtimePaths.targetCwdForSession, join(cwd, "launch-cwd"));
		assert.ok(plan.subagentSessionFile.startsWith(`${parentSessionDir}/`));

		assert.equal(plan.capability.tools, "read,bash");
		assert.equal(plan.capability.skills, "none");
		assert.equal(plan.capability.injectSkills, undefined);
		assert.deepEqual(plan.capability.extensions, []);
		assert.deepEqual([...plan.capability.denySet].sort(), ["bash", "subagent", "subagent_kill", "subagent_peek", "subagent_resume"]);
		assert.deepEqual(plan.capability.skillLaunchPlan.launchArgs, ["--no-skills"]);
	});

	it("reuses an unfiltered configured npm package from the child Pi root", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const packageRoot = join(agentDir, "npm", "node_modules", "pi-fancy-footer");
		mkdirSync(packageRoot, { recursive: true });
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				npmCommand: ["bun"],
				packages: ["npm:pi-fancy-footer"],
			}),
		);
		writeFileSync(
			join(packageRoot, "package.json"),
			JSON.stringify({
				name: "pi-fancy-footer",
				version: "1.4.0",
				pi: { extensions: ["src/index.ts"] },
			}),
		);

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "npm:pi-fancy-footer",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, [packageRoot]);
	});

	it("reuses an exactly configured Git package from the child Pi root", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const packageRoot = join(agentDir, "git", "github.com", "example", "footer-extension");
		mkdirSync(packageRoot, { recursive: true });
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ packages: ["git:github.com/example/footer-extension"] }),
		);
		writeFileSync(
			join(packageRoot, "package.json"),
			JSON.stringify({
				name: "footer-extension",
				version: "1.0.0",
				pi: { extensions: ["src/index.ts"] },
			}),
		);

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "git:github.com/example/footer-extension",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, [packageRoot]);
	});

	it("keeps Git on temporary resolution when the requested ref differs", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const packageRoot = join(agentDir, "git", "github.com", "example", "footer-extension");
		mkdirSync(packageRoot, { recursive: true });
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				packages: ["git:github.com/example/footer-extension@v2"],
			}),
		);
		writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "footer-extension", version: "2.0.0" }));

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "git:github.com/example/footer-extension@v1",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, ["git:github.com/example/footer-extension@v1"]);
	});

	it("keeps temporary resolution when a configured npm package is not installed", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:missing-footer"] }));

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "npm:missing-footer",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, ["npm:missing-footer"]);
	});

	it("does not reuse project packages for an untrusted background child", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const projectPackageRoot = join(cwd, ".pi", "npm", "node_modules", "project-footer");
		mkdirSync(projectPackageRoot, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), "{}");
		writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:project-footer"] }));
		writeFileSync(
			join(projectPackageRoot, "package.json"),
			JSON.stringify({ name: "project-footer", version: "1.0.0" }),
		);

		const base = {
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "npm:project-footer",
				trustProject: true,
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
		};

		const background = await buildChildLaunchPlan({
			...base,
			mode: "background",
		});
		assert.deepEqual(background.capability.extensions, ["npm:project-footer"]);

		const interactive = await buildChildLaunchPlan({
			...base,
			mode: "interactive",
		});
		assert.deepEqual(interactive.capability.extensions, [projectPackageRoot]);
	});

	it("honors final approval flags when resolving project packages", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const projectPackageRoot = join(cwd, ".pi", "npm", "node_modules", "project-footer");
		mkdirSync(projectPackageRoot, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), "{}");
		writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:project-footer"] }));
		writeFileSync(
			join(projectPackageRoot, "package.json"),
			JSON.stringify({ name: "project-footer", version: "1.0.0" }),
		);

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "npm:project-footer",
				flags: "--approve",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, [projectPackageRoot]);
	});

	it("keeps explicitly versioned npm sources on Pi's temporary resolver", async () => {
		const cwd = createTestDir();
		const agentDir = join(cwd, "agent-root");
		const packageRoot = join(agentDir, "npm", "node_modules", "pi-fancy-footer");
		mkdirSync(packageRoot, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:pi-fancy-footer"] }));
		writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "pi-fancy-footer", version: "1.4.0" }));

		const plan = await buildChildLaunchPlan({
			params: {
				name: "footer-check",
				task: "report the footer version",
				title: "Footer check",
				agent: "reviewer",
			},
			agentDefs: {
				extensions: "npm:pi-fancy-footer@1.3.2",
				env: `PI_CODING_AGENT_DIR=${agentDir}`,
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			mode: "background",
		});

		assert.deepEqual(plan.capability.extensions, ["npm:pi-fancy-footer@1.3.2"]);
	});

	it("accepts Pi thinking levels without maintaining a local level list", async () => {
		const cwd = createTestDir();
		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
				model: "zai-messages/glm-5.2:max",
			},
			agentDefs: {
				allowedModels: "zai-messages/glm-5.2:max",
			},
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			modelRegistry: {
				getAvailable: () => [
					{
						provider: "zai-messages",
						id: "glm-5.2",
						thinkingLevelMap: { max: "max" },
					},
				],
			},
		});

		assert.equal(plan.effectiveModel, "zai-messages/glm-5.2");
		assert.equal(plan.effectiveThinking, "max");
		assert.equal(plan.effectiveModelRef, "zai-messages/glm-5.2:max");

		await assert.rejects(
			() =>
				buildChildLaunchPlan({
					params: {
						name: "code-review",
						task: "review the diff",
						title: "Code review",
						agent: "reviewer",
						model: "zai-messages/glm-5.2:ultra",
					},
					agentDefs: null,
					parentCwd: cwd,
					parentSessionDir: join(cwd, "parent-sessions"),
					modelRegistry: {
						getAvailable: () => [
							{
								provider: "zai-messages",
								id: "glm-5.2",
								reasoning: true,
								thinkingLevelMap: { max: "max" },
							},
						],
					},
				}),
			/Unknown model override 'zai-messages\/glm-5\.2:ultra'/,
		);
	});

	it("enforces allowed models after resolving bare model ids", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");

		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
				model: "glm-5.1:high",
			},
			agentDefs: {
				model: "zai-messages/glm-5-turbo:off",
				allowedModels: "zai-messages/glm-5.1:high",
			},
			parentCwd: cwd,
			parentSessionDir,
			parentModelRef: "zai-messages/glm-5-turbo",
			parentThinking: "medium",
			modelRegistry: {
				getAvailable: () => [
					{ provider: "zai-messages", id: "glm-5.1" },
					{ provider: "zai-messages", id: "glm-5-turbo" },
				],
			},
		});

		assert.equal(plan.effectiveModelRef, "zai-messages/glm-5.1:high");

		await assert.rejects(
			() =>
				buildChildLaunchPlan({
					params: {
						name: "code-review",
						task: "review the diff",
						title: "Code review",
						agent: "reviewer",
						model: "glm-5.1",
					},
					agentDefs: {
						allowedModels: "openai-ws/gpt-5.5:low",
					},
					parentCwd: cwd,
					parentSessionDir,
					parentModelRef: "zai-messages/glm-5-turbo",
					parentThinking: "medium",
					modelRegistry: {
						getAvailable: () => [
							{ provider: "zai-messages", id: "glm-5.1" },
							{ provider: "zai-messages", id: "glm-5-turbo" },
						],
					},
				}),
			/Model 'zai-messages\/glm-5\.1:medium' is not allowed for agent 'reviewer'/,
		);
	});

	it("resolves bare agent default models before allowed model checks", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");

		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
			},
			agentDefs: {
				model: "glm-5.1:high",
				allowedModels: "openai-ws/gpt-5.5:low",
			},
			parentCwd: cwd,
			parentSessionDir,
			parentModelRef: "zai-messages/glm-5-turbo",
			parentThinking: "medium",
			modelRegistry: {
				getAvailable: () => [
					{ provider: "zai-messages", id: "glm-5.1" },
					{ provider: "zai-messages", id: "glm-5-turbo" },
				],
			},
		});

		assert.equal(plan.effectiveModelRef, "zai-messages/glm-5.1:high");
	});

	describe("model the user named without the full ref", () => {
		const registry = {
			getAvailable: () => [
				{ provider: "openrouter", id: "openai/gpt-6-luna" },
				{ provider: "openrouter", id: "openai/gpt-6-luna:batch" },
				{ provider: "openrouter", id: "openai/gpt-6-luna-pro" },
				{ provider: "openrouter", id: "nvidia/nemotron-3.5-super-vl" },
				{ provider: "kilo", id: "nvidia/nemotron-3.5-super-vl" },
				{ provider: "cline", id: "nvidia/nemotron-3.5-super-vl" },
				{ provider: "openai-codex", id: "gpt-6-terra" },
			],
		};
		const resolve = (model: string, parentModelRef?: string) =>
			resolveAvailableModelRef(model, undefined, false, registry, parentModelRef).model;

		it("finds an id stored with a vendor prefix from the bare model name", () => {
			assert.equal(resolve("gpt-6-luna"), "openrouter/openai/gpt-6-luna");
		});

		it("treats vendor/model as a whole id when no provider has that name", () => {
			assert.equal(resolve("openai/gpt-6-luna"), "openrouter/openai/gpt-6-luna");
		});

		it("prefers the parent's provider among several vendor-prefixed matches", () => {
			assert.equal(resolve("nemotron-3.5-super-vl", "kilo/some-model"), "kilo/nvidia/nemotron-3.5-super-vl");
		});

		it("lists the full refs when several providers match", () => {
			assert.throws(
				() => resolve("nemotron-3.5-super-vl", "openai-codex/gpt-6-terra"),
				/Ambiguous model override 'nemotron-3\.5-super-vl'\. Use one of: openrouter\/nvidia\/nemotron-3\.5-super-vl, kilo\/nvidia\/nemotron-3\.5-super-vl, cline\/nvidia\/nemotron-3\.5-super-vl\./,
			);
		});

		it("still rejects a model nobody offers", () => {
			assert.throws(() => resolve("gpt-6-sol"), /Unknown model override 'gpt-6-sol'/);
		});
	});

	it("passes bare agent default models through untouched without allowed-models", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");

		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
			},
			agentDefs: {
				model: "some-bare-model",
			},
			parentCwd: cwd,
			parentSessionDir,
			modelRegistry: {
				getAvailable: () => [{ provider: "zai-messages", id: "glm-5.1" }],
			},
		});

		assert.equal(plan.effectiveModel, "some-bare-model");
	});

	it("treats allowed model refs without thinking as model-wide entries", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");
		const base = {
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
				model: "zai-messages/glm-5.1:high",
			},
			parentCwd: cwd,
			parentSessionDir,
		};

		await assert.doesNotReject(() =>
			buildChildLaunchPlan({
				...base,
				agentDefs: {
					model: "zai-messages/glm-5-turbo:off",
					allowedModels: "zai-messages/glm-5.1",
				},
			}),
		);

		await assert.rejects(
			() =>
				buildChildLaunchPlan({
					...base,
					agentDefs: {
						model: "zai-messages/glm-5-turbo:off",
						allowedModels: "zai-messages/glm-5.1:low",
					},
				}),
			/Model 'zai-messages\/glm-5\.1:high' is not allowed for agent 'reviewer'/,
		);
	});

	it("allows the inherited parent model when no agent default is set", async () => {
		const cwd = createTestDir();
		const parentSessionDir = join(cwd, "parent-sessions");

		const plan = await buildChildLaunchPlan({
			params: {
				name: "code-review",
				task: "review the diff",
				title: "Code review",
				agent: "reviewer",
			},
			agentDefs: { allowedModels: "nahcrof/glm-5.1:off" },
			parentCwd: cwd,
			parentSessionDir,
			parentModelRef: "zai-messages/glm-5-turbo",
			parentThinking: "off",
			modelRegistry: {
				getAvailable: () => [
					{ provider: "zai-messages", id: "glm-5-turbo" },
					{ provider: "nahcrof", id: "glm-5.1" },
				],
			},
		});

		assert.equal(plan.effectiveModelRef, "zai-messages/glm-5-turbo:off");
	});

	describe("model ids that end in a non-thinking suffix", () => {
		const cwd = createTestDir();
		const base = {
			parentCwd: cwd,
			parentSessionDir: join(cwd, "parent-sessions"),
			parentModelRef: "x/parent",
			parentThinking: "medium",
			modelRegistry: {
				getAvailable: () => [
					{ provider: "x", id: "y:free", reasoning: true },
					{ provider: "x", id: "parent", reasoning: true },
				],
			},
		};
		const params = { name: "free", task: "say hi", title: "Free", agent: "free" };

		it("keeps :free in the agent model and takes thinking from frontmatter", async () => {
			const plan = await buildChildLaunchPlan({ ...base, params, agentDefs: { model: "x/y:free", thinking: "low" } });
			assert.equal(plan.effectiveModel, "x/y:free");
			assert.equal(plan.effectiveThinking, "low");
			assert.equal(plan.effectiveModelRef, "x/y:free:low");
		});

		it("lets a thinking suffix after :free win over frontmatter thinking", async () => {
			const plan = await buildChildLaunchPlan({ ...base, params, agentDefs: { model: "x/y:free:high", thinking: "low" } });
			assert.equal(plan.effectiveModel, "x/y:free");
			assert.equal(plan.effectiveThinking, "high");
			assert.equal(plan.effectiveModelRef, "x/y:free:high");
		});

		it("accepts a launch model override that ends in :free", async () => {
			const plan = await buildChildLaunchPlan({ ...base, params: { ...params, model: "x/y:free" }, agentDefs: null });
			assert.equal(plan.effectiveModel, "x/y:free");
			assert.equal(plan.effectiveThinking, "medium");
			assert.equal(plan.effectiveModelRef, "x/y:free:medium");

			const withThinking = await buildChildLaunchPlan({
				...base,
				params: { ...params, model: "x/y:free:high" },
				agentDefs: null,
			});
			assert.equal(withThinking.effectiveModelRef, "x/y:free:high");
		});

		it("checks allowed-models entries that end in :free", async () => {
			const plan = await buildChildLaunchPlan({
				...base,
				params: { ...params, model: "x/y:free", thinking: "low" },
				agentDefs: { model: "x/parent", allowedModels: "x/y:free" },
			});
			assert.equal(plan.effectiveModelRef, "x/y:free:low");

			await assert.rejects(
				() =>
					buildChildLaunchPlan({
						...base,
						params: { ...params, model: "x/y:free:high" },
						agentDefs: { model: "x/parent", allowedModels: "x/y:free:low" },
					}),
				/Model 'x\/y:free:high' is not allowed for agent 'free'/,
			);
		});

		it("points a thinking value that completes a model id back to the model", async () => {
			const hint = /Thinking level 'free' is not a Pi thinking level, but model 'x\/y:free' exists\. Pass 'x\/y:free' as model/;
			await assert.rejects(
				() => buildChildLaunchPlan({ ...base, params: { ...params, model: "x/y", thinking: "free" }, agentDefs: null }),
				hint,
			);
			await assert.rejects(
				() =>
					buildChildLaunchPlan({
						...base,
						modelRegistry: {
							getAvailable: () => [
								{ provider: "x", id: "y", reasoning: true },
								{ provider: "x", id: "y:free", reasoning: true },
							],
						},
						params: { ...params, model: "x/y", thinking: "free" },
						agentDefs: null,
					}),
				hint,
			);
		});

		it("rejects a thinking value that is not a Pi thinking level with Pi's level list", async () => {
			await assert.rejects(
				() =>
					buildChildLaunchPlan({ ...base, params: { ...params, model: "x/y:free", thinking: "ultra" }, agentDefs: null }),
				/Invalid thinking level "ultra"\. Valid values: off, minimal, low, medium, high, xhigh, max/,
			);
		});
	});
});
