import {
	assert,
	closeSurface,
	createSurface,
	createSurfaceSplit,
	createTestDir,
	describe,
	execFileSync,
	existsSync,
	exitStatusVar,
	getMuxBackend,
	isFishShell,
	isMuxAvailable,
	isTmuxAvailable,
	it,
	join,
	muxSetupHint,
	ORIGINAL_ENV,
	pollForExit,
	readFileSync,
	readScreen,
	readScreenAsync,
	renameCurrentTab,
	renameWorkspace,
	rmSync,
	sendCommand,
	shellEscape,
	sleep,
	writeExecutable,
	writeFileSync,
} from "../support/index.ts";

describe("mux.ts", async () => {
	describe("shellEscape", async () => {
		it("wraps in single quotes", async () => {
			assert.equal(shellEscape("hello"), "'hello'");
		});

		it("escapes single quotes", async () => {
			assert.equal(shellEscape("it's"), "'it'\\''s'");
		});

		it("handles empty string", async () => {
			assert.equal(shellEscape(""), "''");
		});

		it("handles special characters", async () => {
			const input = 'echo "hello $world" && rm -rf /';
			const escaped = shellEscape(input);
			assert.ok(escaped.startsWith("'"));
			assert.ok(escaped.endsWith("'"));
			assert.ok(escaped.includes("$world"));
		});
	});

	describe("environment helpers", async () => {
		it("detects fish shell and the correct exit status variable", async () => {
			process.env.SHELL = "/usr/bin/fish";
			assert.equal(isFishShell(), true);
			assert.equal(exitStatusVar(), "$status");

			process.env.SHELL = "/bin/zsh";
			assert.equal(isFishShell(), false);
			assert.equal(exitStatusVar(), "$?");
		});

		it("selects tmux when it is the available runtime", async () => {
			const dir = createTestDir();
			writeExecutable(dir, "tmux", "#!/usr/bin/env bash\nexit 0\n");
			process.env.PATH = `${dir}:${process.env.PATH ?? ""}`;
			process.env.PI_SUBAGENT_MUX = "tmux";
			process.env.TMUX = "test-tmux-socket";

			assert.equal(getMuxBackend(), "tmux");
			assert.equal(isMuxAvailable(), true);
		});

		it("returns null when the preferred backend is unavailable", async () => {
			process.env.PI_SUBAGENT_MUX = "tmux";
			delete process.env.TMUX;

			assert.equal(getMuxBackend(), null);
			assert.equal(isMuxAvailable(), false);
		});

		it("returns a setup hint for the selected preference", async () => {
			process.env.PI_SUBAGENT_MUX = "tmux";
			assert.match(muxSetupHint(), /tmux new -A -s pi 'pi'/);

			process.env.PI_SUBAGENT_MUX = "rex";
			assert.match(muxSetupHint(), /Rex terminal/);
		});
	});

	describe("exit sidecar polling", async () => {
		it("returns a done result from the session exit sidecar", async () => {
			const dir = createTestDir();
			const sessionFile = join(dir, "child.jsonl");
			writeFileSync(sessionFile, "");
			writeFileSync(`${sessionFile}.exit`, JSON.stringify({ type: "done" }));

			try {
				const result = await pollForExit("ignored", new AbortController().signal, {
					interval: 10,
					sessionFile,
				});
				assert.equal(result.reason, "done");
				assert.equal(result.exitCode, 0);
				assert.equal(existsSync(`${sessionFile}.exit`), false);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("returns a ping result from the session exit sidecar", async () => {
			const dir = createTestDir();
			const sessionFile = join(dir, "child.jsonl");
			writeFileSync(sessionFile, "");
			writeFileSync(
				`${sessionFile}.exit`,
				JSON.stringify({
					type: "ping",
					name: "Ping Child",
					message: "Need input",
				}),
			);

			try {
				const result = await pollForExit("ignored", new AbortController().signal, {
					interval: 10,
					sessionFile,
				});
				assert.equal(result.reason, "ping");
				assert.equal(result.exitCode, 0);
				assert.deepEqual(result.ping, {
					name: "Ping Child",
					message: "Need input",
				});
				assert.equal(existsSync(`${sessionFile}.exit`), false);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	});

	const canRunTmuxIntegration = !!ORIGINAL_ENV.TMUX && !!ORIGINAL_ENV.TMUX_PANE && isTmuxAvailable();

	describe("tmux integration", async () => {
		const maybeIt = canRunTmuxIntegration ? it : it.skip;

		maybeIt("creates panes, sends commands, reads output, and closes them", async () => {
			let baseSurface: string | undefined;
			let splitSurface: string | undefined;
			const marker = `pane-output-${Date.now()}`;

			try {
				baseSurface = await createSurface("Pi Test Base");
				splitSurface = createSurfaceSplit("Pi Test Split", "down", baseSurface);
				assert.notEqual(baseSurface, splitSurface);

				sendCommand(splitSurface, `printf '${marker}'`);
				await sleep(250);

				assert.match(readScreen(splitSurface, 20).replace(/\s+/g, ""), new RegExp(marker));
				assert.match((await readScreenAsync(splitSurface, 20)).replace(/\s+/g, ""), new RegExp(marker));
			} finally {
				if (splitSurface) {
					try {
						closeSurface(splitSurface);
					} catch {}
				}
				if (baseSurface) {
					try {
						closeSurface(baseSurface);
					} catch {}
				}
			}

			await sleep(150);
			const panes = execFileSync("tmux", ["list-panes", "-a", "-F", "#{pane_id}"], {
				encoding: "utf8",
			});
			if (baseSurface) assert.ok(!panes.includes(baseSurface));
			if (splitSurface) assert.ok(!panes.includes(splitSurface));
		});

		maybeIt("renames the current tmux window and session", async () => {
			const paneId = ORIGINAL_ENV.TMUX_PANE!;
			const windowId = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{window_id}"], {
				encoding: "utf8",
			}).trim();
			const sessionId = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{session_id}"], {
				encoding: "utf8",
			}).trim();
			const originalWindowName = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{window_name}"], {
				encoding: "utf8",
			}).trim();
			const originalSessionName = execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{session_name}"], {
				encoding: "utf8",
			}).trim();

			try {
				process.env.PI_SUBAGENT_RENAME_TMUX_WINDOW = "1";
				renameCurrentTab("Pi Test Window");
				assert.equal(
					execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{window_name}"], {
						encoding: "utf8",
					}).trim(),
					"Pi Test Window",
				);

				process.env.PI_SUBAGENT_RENAME_TMUX_SESSION = "1";
				renameWorkspace("Pi Test Session");
				assert.equal(
					execFileSync("tmux", ["display-message", "-p", "-t", paneId, "#{session_name}"], {
						encoding: "utf8",
					}).trim(),
					"Pi Test Session",
				);
			} finally {
				execFileSync("tmux", ["rename-window", "-t", windowId, originalWindowName], { encoding: "utf8" });
				execFileSync("tmux", ["rename-session", "-t", sessionId, originalSessionName], { encoding: "utf8" });
			}
		});

		maybeIt("polls until the subagent completion sentinel appears", async () => {
			const surface = await createSurface("Pi Test Poll");

			try {
				sendCommand(surface, "sleep 0.1; printf '__SUBAGENT_DONE_7__'");
				const ticks: number[] = [];
				const result = await pollForExit(surface, new AbortController().signal, {
					interval: 50,
					onTick(elapsed) {
						ticks.push(elapsed);
					},
				});

				assert.equal(result.exitCode, 7);
				assert.ok(ticks.length >= 0);
			} finally {
				try {
					closeSurface(surface);
				} catch {}
			}
		});

		maybeIt("aborts polling when the caller aborts", async () => {
			const surface = await createSurface("Pi Test Abort");
			const controller = new AbortController();

			try {
				const pending = pollForExit(surface, controller.signal, {
					interval: 200,
				});
				setTimeout(() => controller.abort(), 50);
				await assert.rejects(pending, /Aborted/);
			} finally {
				try {
					closeSurface(surface);
				} catch {}
			}
		});
	});

	describe("fake backend integration", async () => {
		it("gates tmux window renaming behind PI_SUBAGENT_RENAME_TMUX_WINDOW", async () => {
			const dir = createTestDir();
			const logFile = join(dir, "tmux.log");
			writeFileSync(logFile, "");
			writeExecutable(
				dir,
				"tmux",
				`#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_TMUX_LOG"
if [ "$1" = "display-message" ]; then
  if [ "$5" = '#{window_id}' ]; then printf '@1\n';
  elif [ "$5" = '#{session_id}' ]; then printf '$1\n';
  fi
fi
`,
			);

			process.env.PATH = `${dir}:${ORIGINAL_ENV.PATH}`;
			process.env.PI_SUBAGENT_MUX = "tmux";
			process.env.TMUX = "fake-tmux-socket";
			process.env.TMUX_PANE = "%1";
			process.env.FAKE_TMUX_LOG = logFile;

			renameCurrentTab("Ignored by default");
			let log = readFileSync(logFile, "utf8");
			assert.doesNotMatch(log, /rename-window/);

			process.env.PI_SUBAGENT_RENAME_TMUX_WINDOW = "1";
			renameCurrentTab("Enabled rename");
			log = readFileSync(logFile, "utf8");
			assert.match(log, /rename-window/);
		});

		it("splits tmux surfaces only when measured geometry is safe", async () => {
			const dir = createTestDir();
			const logFile = join(dir, "tmux-surface.log");
			writeFileSync(logFile, "");
			writeExecutable(
				dir,
				"tmux",
				`#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_TMUX_LOG"
if [ "$1" = "display-message" ]; then
  if [ "$FAKE_TMUX_GEOMETRY" = "wide" ]; then printf '160 40 160 40 1\n';
  elif [ "$FAKE_TMUX_GEOMETRY" = "three-fit" ]; then printf '76 52 153 52 2\n';
  elif [ "$FAKE_TMUX_GEOMETRY" = "narrow" ]; then printf '40 8 80 8 8\n';
  else exit 1;
  fi
elif [ "$1" = "split-window" ]; then
  printf '%%split\n'
elif [ "$1" = "new-window" ]; then
  printf '%%window\n'
fi
`,
			);

			process.env.PATH = `${dir}:${ORIGINAL_ENV.PATH}`;
			process.env.PI_SUBAGENT_MUX = "tmux";
			process.env.TMUX = "fake-tmux-socket";
			process.env.TMUX_PANE = "%1";
			process.env.FAKE_TMUX_LOG = logFile;

			process.env.FAKE_TMUX_GEOMETRY = "wide";
			assert.equal(await createSurface("Wide Tmux"), "%split");
			let log = readFileSync(logFile, "utf8");
			assert.match(log, /split-window -d -h -t %1 -P -F #\{pane_id\}/);
			assert.match(log, /select-layout -t %1 even-horizontal/);
			assert.doesNotMatch(log, /new-window/);

			writeFileSync(logFile, "");
			process.env.FAKE_TMUX_GEOMETRY = "three-fit";
			assert.equal(await createSurface("Third Tmux"), "%split");
			log = readFileSync(logFile, "utf8");
			assert.match(log, /split-window -d -h -t %1 -P -F #\{pane_id\}/);
			assert.match(log, /select-layout -t %1 tiled/);
			assert.doesNotMatch(log, /new-window/);

			writeFileSync(logFile, "");
			process.env.FAKE_TMUX_GEOMETRY = "narrow";
			assert.equal(await createSurface("Narrow Tmux"), "%window");
			log = readFileSync(logFile, "utf8");
			assert.doesNotMatch(log, /split-window/);
			assert.match(log, /new-window -d -P -F #\{pane_id\}/);
		});
	});
});
