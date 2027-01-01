import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_CODE_MOD_MIN_VERSION, type InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { resolveInboxLaunch } from "@plannotator/shared/config";
import { CLAUDE_PROJECT_SETTINGS_MAX_BYTES, claudePluginStateFromScopes, createAgentEnvironmentFor, type AgentEnvironment } from "./inbox-agents";
import type { LaunchHostContext } from "./inbox-launch-host";
import { agentByShort, CLAUDE_AUTH_SIGNED_OUT_TTL_MS, CLAUDE_LAUNCH_MIN_VERSION, CLAUDE_OTHER_SIGN_IN_ENV, claudeAttachCommand, claudeAuthState, createClaudeHost, createClaudeLaunchHost, parseAgentsJson, parseBackgrounded, refusedForMode, startFailureOf, versionAtLeast, type ClaudeLaunchMode } from "./inbox-launch-claude";

describe("parseBackgrounded", () => {
  test("reads the short id and name from the line Claude Code 2.1.314 prints (bg-test RESULTS)", () => {
    const stdout = "Starting background service…\nbackgrounded · 844d238d · bgtest-B (idle — send a prompt to start)\n";
    expect(parseBackgrounded(stdout)).toEqual({ short: "844d238d", name: "bgtest-B" });
    expect(parseBackgrounded("backgrounded · ad91b9e9 · bgperm")).toEqual({ short: "ad91b9e9", name: "bgperm" });
  });

  test("anything else is not a start", () => {
    expect(parseBackgrounded("Error: Workspace not trusted")).toBeNull();
    expect(parseBackgrounded("backgrounded · XYZ · name")).toBeNull();
  });
});

describe("agentByShort", () => {
  const agents = parseAgentsJson(
    JSON.stringify([
      { id: "844d238d", sessionId: "844d238d-0000-4000-8000-000000000001", status: "idle", state: "running" },
      { sessionId: "2b2ff057-0000-4000-8000-000000000002", status: null, state: "stopped" },
      { sessionId: "2b2ff099-0000-4000-8000-000000000003", status: "busy", state: "running" },
      { id: "no-session" },
    ]),
  )!;

  test("drops entries without a session id and falls back to the session id's prefix", () => {
    expect(agents.map((a) => a.id)).toEqual(["844d238d", "2b2ff057", "2b2ff099"]);
    expect(agentByShort(agents, "844d238d")?.sessionId).toBe("844d238d-0000-4000-8000-000000000001");
    expect(agentByShort(agents, "2b2ff057")?.state).toBe("stopped");
  });

  test("an ambiguous prefix matches nothing, so a launch never adopts another session", () => {
    expect(agentByShort(agents, "2b2ff0")).toBeNull();
  });

  test("output that is not a JSON list is unreadable", () => {
    expect(parseAgentsJson("not json")).toBeNull();
    expect(parseAgentsJson("{}")).toBeNull();
  });
});

describe("claude agents --json --all past 64 KiB", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A listing like one seen in use (274 sessions, 72 KB): over the 64 Ki every other call keeps. */
  const listing = (count: number) =>
    JSON.stringify(
      Array.from({ length: count }, (_, i) => {
        const hex = i.toString(16).padStart(8, "0");
        return { id: hex, cwd: "/home/someone/projects/a-repository-with-a-long-name", kind: "bg", startedAt: 1764075600000 + i, sessionId: `${hex}-0000-4000-8000-000000000000`, name: `Inbox session number ${i}`, state: "stopped" };
      }).concat([{ id: "f08bbdb5", cwd: "/p", kind: "bg", startedAt: 1, sessionId: "f08bbdb5-0000-4000-8000-000000000000", name: "waits", state: "blocked", status: "waiting", waitingFor: "permission prompt" } as never]),
    );

  test.skipIf(process.platform === "win32")("the real spawn keeps all of it: every entry parses and the last one's permission prompt reads", async () => {
    const root = mkdtempSync(join(tmpdir(), "claude-agents-big-"));
    dirs.push(root);
    const bin = join(root, "bin");
    mkdirSync(bin);
    const out = join(root, "agents.json");
    const text = listing(400);
    expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024);
    writeFileSync(out, text);
    writeFileSync(join(bin, "claude"), ["#!/bin/sh", `[ "$1" = agents ] && cat ${JSON.stringify(out)}`].join("\n"), { mode: 0o755 });
    const env = () => createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, PATH: `${bin}:/usr/bin:/bin` } });
    const logged: string[] = [];
    const host = createClaudeHost({ environment: async () => env(), files: env, log: (line) => logged.push(line) });
    const agents = await host.agents();
    expect(agents?.length).toBe(401);
    expect(agentByShort(agents!, "f08bbdb5")).toMatchObject({ status: "waiting", waitingFor: "permission prompt" });
    expect(logged).toEqual([]);
  });

  test("output that does not parse is logged with its byte count, never read silently as no host", async () => {
    const cut = listing(400).slice(0, 64 * 1024);
    const env: AgentEnvironment = { platform: "darwin", homeDir: "/home", env: {}, which: () => "/bin/claude", run: async () => ({ exitCode: 0, timedOut: false, stdout: cut, stderr: "" }) };
    const logged: string[] = [];
    const host = createClaudeHost({ environment: async () => env, files: () => env, log: (line) => logged.push(line) });
    expect(await host.agents()).toBeNull();
    expect(logged).toEqual([`claude agents --json --all: ${64 * 1024} bytes of stdout that are not a JSON list; no host read`]);
  });

  test("a failed read is logged too", async () => {
    const env: AgentEnvironment = { platform: "darwin", homeDir: "/home", env: {}, which: () => "/bin/claude", run: async () => ({ exitCode: 1, timedOut: false, stdout: "", stderr: "boom\nmore" }) };
    const logged: string[] = [];
    const host = createClaudeHost({ environment: async () => env, files: () => env, log: (line) => logged.push(line) });
    expect(await host.agents("/p")).toBeNull();
    expect(logged).toEqual(["claude agents --json --all --cwd /p: exit 1, 0 bytes of stdout; no host read (boom)"]);
  });
});

test.skipIf(process.platform === "win32")("listing sessions never uses the saved login, and only the list runs without it", async () => {
  // A `claude` that does as the real one with a login due for renewal: `agents` spends the saved login and exits before
  // it saves the new one, unless a token in the env stands in for it. Every other call records the token it was given.
  const root = mkdtempSync(join(tmpdir(), "claude-agents-login-"));
  try {
    const bin = join(root, "bin");
    const login = join(root, ".credentials.json");
    const tokens = join(root, "tokens.txt");
    mkdirSync(bin);
    writeFileSync(login, "made-up login, due for renewal");
    writeFileSync(
      join(bin, "claude"),
      [
        "#!/bin/sh",
        `if [ "$1" = agents ]; then`,
        `  [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || echo spent > ${JSON.stringify(login)}`,
        `  echo '[{"id":"4f1c9a2e","sessionId":"4f1c9a2e-0000-4000-8000-000000000000","status":"idle","state":"running"}]'`,
        "else",
        `  echo "$1 [$CLAUDE_CODE_OAUTH_TOKEN]" >> ${JSON.stringify(tokens)}`,
        `  [ "$1" = --bg ] && echo "backgrounded · 4f1c9a2e · Smoke"`,
        "  true",
        "fi",
      ].join("\n"),
      { mode: 0o755 },
    );
    const env = createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, PATH: `${bin}:/usr/bin:/bin` } });
    const host = createClaudeHost({ environment: async () => env, files: () => env });
    expect((await host.agents())?.map((a) => a.id)).toEqual(["4f1c9a2e"]);
    // A start reads the list too, for the session's full id.
    expect((await host.start({ folder: root, shownFolder: "~", name: "Smoke", settingsPath: "/s.json", mode: "auto", allowBypass: false, environment: env })).ok).toBe(true);
    expect(readFileSync(login, "utf8")).toBe("made-up login, due for renewal");
    await host.respawn("4f1c9a2e", env);
    await host.stop("4f1c9a2e");
    // A session or the supervisor started with the stand-in would be signed out.
    expect(readFileSync(tokens, "utf8")).toBe("--bg []\nrespawn []\nstop []\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("startFailureOf", () => {
  test("Claude's untrusted-folder error becomes the run line's untrusted cause with the folder", () => {
    const failure = startFailureOf({ exitCode: 1, timedOut: false, stdout: "", stderr: "Error: Workspace not trusted. Run claude in /x first." }, "~/oss/side");
    expect(failure.code).toBe("untrusted");
    expect(failure.text).toStartWith("~/oss/side isn't a trusted folder yet.");
  });

  test("otherwise the first real output line, skipping the supervisor's banner", () => {
    expect(startFailureOf({ exitCode: 2, timedOut: false, stdout: "Starting background service…\nboom: no tty", stderr: "" }, "/x")).toEqual({ code: "failed", text: "boom: no tty" });
    expect(startFailureOf({ exitCode: 3, timedOut: false, stdout: "", stderr: "" }, "/x").text).toBe("claude exited with code 3.");
    expect(startFailureOf({ exitCode: -1, timedOut: true, stdout: "", stderr: "" }, "/x").text).toContain("too long");
  });
});

test("versionAtLeast compares numerically, not as text", () => {
  expect(versionAtLeast("2.1.314", "2.1.314")).toBe(true);
  expect(versionAtLeast("2.10.0", "2.1.314")).toBe(true);
  expect(versionAtLeast("2.1.99", "2.1.314")).toBe(false);
});

test("the plugin's scopes by Claude Code's precedence: managed, then the project's local and shared files, then the user's", () => {
  const state = (on: Partial<Record<"managed" | "local" | "project" | "user", boolean>>) =>
    claudePluginStateFromScopes(
      (["managed", "local", "project", "user"] as const).map((scope) => ({ scope, on: on[scope] })),
      false,
    );
  expect(state({ managed: false, local: true, project: true, user: true })).toEqual({ state: "disabled", managed: true });
  expect(state({ local: false, project: true, user: true }).state).toBe("disabled");
  expect(state({ local: true, project: false, user: false }).state).toBe("enabled");
  expect(state({ project: true, user: false }).state).toBe("enabled");
  expect(state({ project: false, user: true }).state).toBe("disabled");
  expect(state({ user: true }).state).toBe("enabled");
  expect(state({}).state).toBe("absent");
});

test("the attach command quotes the folder for the shell", () => {
  expect(claudeAttachCommand("/Users/me/it's here", "4f1c9a2e")).toBe("cd '/Users/me/it'\\''s here' && claude attach 4f1c9a2e");
});

describe("the person's shared Claude supervisor survives our calls", () => {
  const dirs: string[] = [];
  const pids: number[] = [];
  afterEach(() => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** A CLI that starts a background daemon (as `claude` may start `claude daemon run`), then hangs. `sleep 30 &` in a non-interactive sh stays in the CLI's process group: the case a group kill would take down. */
  const hangingCli = () => {
    const dir = mkdtempSync(join(tmpdir(), "launch-group-"));
    dirs.push(dir);
    const cli = join(dir, "cli.sh");
    writeFileSync(cli, `#!/bin/sh\nsleep 30 &\necho $! > ${JSON.stringify(join(dir, "daemon.pid"))}\nexec sleep 30\n`, { mode: 0o755 });
    const env = createAgentEnvironmentFor({ platform: process.platform, homeDir: dir, env: { PATH: "/usr/bin:/bin" } });
    const daemonPid = () => {
      const pid = Number(readFileSync(join(dir, "daemon.pid"), "utf8").trim());
      pids.push(pid);
      return pid;
    };
    /** The call, ended by its own timeout path once the CLI has written its daemon's pid: no fixed window on a busy machine. */
    const runThenTimeOut = async (options: { killGroup?: boolean }) => {
      const abort = new AbortController();
      const running = env.run([cli], { timeoutMs: 30_000, signal: abort.signal, ...options });
      const started = () => existsSync(join(dir, "daemon.pid")) && /^[1-9]\d*\n$/.test(readFileSync(join(dir, "daemon.pid"), "utf8"));
      for (let i = 0; i < 1000 && !started(); i++) await Bun.sleep(10);
      abort.abort();
      return running;
    };
    return { cli, env, daemonPid, runThenTimeOut };
  };

  test.skipIf(process.platform === "win32")("a launch call that times out ends only itself; the daemon it started lives (a group kill would end it)", async () => {
    const own = hangingCli();
    const timedOut = await own.runThenTimeOut({ killGroup: false });
    expect(timedOut.timedOut).toBe(true);
    expect(alive(own.daemonPid())).toBe(true);

    // The default (every other agent CLI) still kills the whole group: the contrast this guards.
    const grouped = hangingCli();
    await grouped.runThenTimeOut({});
    const pid = grouped.daemonPid();
    for (let i = 0; i < 200 && alive(pid); i++) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
  });

  test("every claude call asks for that: start, status, stop, respawn, rm", async () => {
    const seen: { argv: readonly string[]; killGroup: boolean | undefined }[] = [];
    const recording = (stdout: (argv: readonly string[]) => string): AgentEnvironment => ({
      platform: "darwin",
      homeDir: "/home",
      env: {},
      which: () => "/bin/claude",
      run: async (argv, options) => {
        seen.push({ argv, killGroup: options.killGroup });
        return { exitCode: 0, timedOut: false, stdout: stdout(argv), stderr: "" };
      },
    });
    const listing = JSON.stringify([{ id: "4f1c9a2e", sessionId: "4f1c9a2e-0000-0000-0000-000000000000", status: "idle", state: "running" }]);
    const plain = recording(() => listing);
    const host = createClaudeHost({ environment: async () => plain });
    const start = recording(() => "backgrounded · 4f1c9a2e · Smoke\n");
    expect((await host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode: "auto", allowBypass: false, environment: start })).ok).toBe(true);
    await host.agents();
    await host.stop("4f1c9a2e");
    await host.respawn("4f1c9a2e");
    await host.rm("4f1c9a2e");
    expect(seen.map((call) => call.argv[1])).toEqual(["--bg", "agents", "agents", "stop", "respawn", "rm"]);
    expect(seen.every((call) => call.killGroup === false)).toBe(true);
  });
});

test.each([
  { style: "plain", listed: false, stdout: "backgrounded · 4f1c9a2e · Smoke\n" },
  { style: "colored", listed: false, stdout: "backgrounded · \x1b[36m4f1c9a2e\x1b[39m · Smoke\x1b[2m (idle — send a prompt to start)\x1b[22m\n" },
  { style: "colored", listed: true, stdout: "backgrounded · \x1b[36m4f1c9a2e\x1b[39m · Smoke\x1b[2m (idle — send a prompt to start)\x1b[22m\n" },
])("tracks sessions after $style launch output (listed: $listed)", async ({ listed, stdout }) => {
  const calls: string[] = [];
  const env = (stdout: string): AgentEnvironment => ({
    platform: "darwin",
    homeDir: "/home",
    env: {},
    which: () => "/bin/claude",
    run: async (argv) => {
      calls.push(argv.slice(1).join(" "));
      return { exitCode: 0, timedOut: false, stdout, stderr: "" };
    },
  });
  const sessionId = "4f1c9a2e-0000-0000-0000-000000000000";
  const sessions = listed ? [{ id: "4f1c9a2e", sessionId, status: "idle", state: "running" }] : [];
  const host = createClaudeHost({ environment: async () => env(JSON.stringify(sessions)) });
  const result = await host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode: "auto", allowBypass: false, environment: env(stdout) });
  if (listed) {
    expect(result).toMatchObject({ ok: true, session: sessionId, short: "4f1c9a2e" });
    expect(calls).toHaveLength(2);
    return;
  }
  // Clean up before offering Try again, which would otherwise start a second session.
  expect(result.ok).toBe(false);
  expect(calls.slice(-2)).toEqual(["stop 4f1c9a2e", "rm 4f1c9a2e"]);
});

describe("Claude Code as a launch host", () => {
  /** Past the mod's floor (2.1.287) and launch's own (2.1.314). */
  const NEW_ENOUGH = "2.1.326";
  /** Below both: no hooks modules, so the plugin's mod never loads. */
  const TOO_OLD = "2.1.280";
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * The real host over a fake `claude` in `bin`, which records each call's env. The plain env always finds it;
   * `installFolderOnly`: the login PATH does not, as Claude's install folder is searched only by the plain env.
   */
  function world(options: { login?: Record<string, string>; installFolderOnly?: boolean } = {}) {
    const root = mkdtempSync(join(tmpdir(), "launch-claude-host-"));
    dirs.push(root);
    const home = join(root, "home");
    const bin = join(root, "bin");
    const dataDir = join(root, "data");
    const calls = join(root, "calls.log");
    for (const dir of [join(home, ".claude"), bin, dataDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      [
        "#!/bin/sh",
        `echo "$1 FROM_LOGIN=$FROM_LOGIN PATH=$PATH" >> ${JSON.stringify(calls)}`,
        'case "$1" in',
        // `--version`: what the test wrote in version.out, else a Claude Code past both floors (the mod's and launch's).
        `  --version) cat ${JSON.stringify(join(root, "version.out"))} 2>/dev/null || echo "${NEW_ENOUGH} (Claude Code)" ;;`,
        '  --bg) echo "backgrounded · 844d238d · Inbox" ;;',
        `  agents) cat ${JSON.stringify(join(root, "agents.out"))} 2>/dev/null || echo '[{"id":"844d238d","sessionId":"844d238d-0000-4000-8000-000000000001"}]' ;;`,
        // `auth status`: what the test wrote in auth.out (nothing: an answer it can't read), its exit in auth.exit.
        `  auth) cat ${JSON.stringify(join(root, "auth.out"))} 2>/dev/null; exit $(cat ${JSON.stringify(join(root, "auth.exit"))} 2>/dev/null || echo 0) ;;`,
        "esac",
      ].join("\n"),
      { mode: 0o755 },
    );
    const login = { PATH: options.installFolderOnly ? "/usr/bin:/bin" : `${bin}:/usr/bin:/bin`, ...options.login };
    /** What the host told the Inbox's record of the skip-rm-prompts switch, with the session starts made by then (none: before the session runs). */
    const switches: { id: string; on: boolean; ran: string[] }[] = [];
    const ran = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter((call) => /^(--bg|respawn)/.test(call)) : []);
    const context: LaunchHostContext = {
      dataDir,
      homeDir: home,
      platform: process.platform,
      selfCommand: ["plannotator"],
      ownEnv: () => ({ HOME: home, PATH: "" }),
      environment: async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `/usr/bin:/bin:${bin}` } }),
      // As the engine keeps a shell read: CLAUDE_CONFIG_DIR's value, and only "1" for a host's flags.
      shell: () => {
        const kept: Record<string, string> = login.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: login.CLAUDE_CONFIG_DIR } : {};
        for (const name of CLAUDE_OTHER_SIGN_IN_ENV) if ((login as Record<string, string | undefined>)[name]) kept[name] = "1";
        return Object.keys(kept).length > 0 ? kept : null;
      },
      loginEnv: async () => login,
      config: () => resolveInboxLaunch({}),
      launchDir: (id) => join(dataDir, "inbox", "launch", id),
      startLog: () => {},
      displayFolder: (path) => path,
      bridge: { runStateOf: () => null },
      skipRmPrompts: (id, on) => void switches.push({ id, on, ran: ran() }),
      log: () => {},
    };
    const launch: InboxLaunchRecord = { id: "lch_1", agent: "claude-code", session_ref: "844d238d", folder: root, scratch: false, started_at: "2026-11-01T00:00:00.000Z" };
    /** `env`: the settings' env block (PLANNOTATOR_CLAUDE_MOD "0" turns the plugin's mod off, as Claude Code reads it). */
    const pluginOn = (configDir: string, env?: Record<string, string>) => {
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true }, ...(env ? { env } : {}) }));
    };
    const auth = (out: string, exit: number) => {
      writeFileSync(join(root, "auth.out"), out);
      writeFileSync(join(root, "auth.exit"), String(exit));
    };
    /** What `claude --version` prints. Before the world's first check: the answer is kept a minute for the same program. */
    const versionSays = (line: string) => writeFileSync(join(root, "version.out"), line);
    return { root, home, bin, dataDir, login, launch, switches, pluginOn, auth, versionSays, host: createClaudeLaunchHost(context), calls: () => readFileSync(calls, "utf8").trim().split("\n") };
  }

  test("why it can't start comes with a code a linked machine's window words with this machine's name", async () => {
    const w = world();
    expect(await w.host.available()).toMatchObject({ ok: false, code: "plugin_off" });
    w.pluginOn(join(w.home, ".claude"));
    w.auth(JSON.stringify({ loggedIn: false, authMethod: "none" }), 1);
    expect(await w.host.available()).toMatchObject({ ok: false, missing: false, code: "signed_out" });
    // Signed in since: a signed-out answer is kept only a few seconds, so the next look after that says so.
    w.auth(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }), 0);
    expect(await w.host.available()).toMatchObject({ code: "signed_out" });
    await Bun.sleep(CLAUDE_AUTH_SIGNED_OUT_TTL_MS + 100);
    expect(await w.host.available()).toMatchObject({ ok: true });
    // A signed-in answer is kept for a while: no `auth status` per Send.
    const asked = w.calls().filter((line) => line.startsWith("auth ")).length;
    await w.host.available();
    expect(w.calls().filter((line) => line.startsWith("auth ")).length).toBe(asked);
  }, 20_000);

  test("signed out to the check, but the login shell signs Claude Code in another way (a token, a key, a cloud provider): never refused", async () => {
    for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"]) {
      const w = world({ login: { [name]: "set-in-zshrc" } });
      w.pluginOn(join(w.home, ".claude"));
      w.auth(JSON.stringify({ loggedIn: false }), 1);
      expect(await w.host.available()).toMatchObject({ ok: true });
    }
  });

  test("checks asked at once share one `claude auth status`", async () => {
    const w = world();
    w.pluginOn(join(w.home, ".claude"));
    w.auth(JSON.stringify({ loggedIn: false }), 1);
    const answers = await Promise.all([w.host.available(), w.host.available(), w.host.available()]);
    expect(answers.every((a) => !a.ok && a.code === "signed_out")).toBe(true);
    expect(w.calls().filter((line) => line.startsWith("auth ")).length).toBe(1);
  });

  test("a sign-in answer it can't read never takes launch away", async () => {
    const w = world();
    w.pluginOn(join(w.home, ".claude"));
    w.auth("error: unknown command 'auth'\n", 1);
    expect(await w.host.available()).toMatchObject({ ok: true });
  });

  test("a computer with the binary but no plugin is refused first, with the reason: a session there could never reach the Inbox", async () => {
    const w = world();
    expect(await w.host.available()).toMatchObject({ ok: false, missing: false, reason: expect.stringContaining("plugin") });
    w.pluginOn(join(w.home, ".claude"));
    expect(await w.host.available()).toMatchObject({ ok: true, version: NEW_ENOUGH });
  });

  test("Claude Code too old for the plugin's mod: held, with its version and the floor that makes Start work, from the one --version launch already asks", async () => {
    const w = world();
    w.versionSays(`${TOO_OLD} (Claude Code)\n`);
    w.pluginOn(join(w.home, ".claude"));
    const answers = await Promise.all([w.host.available(), w.host.available()]);
    // The mod's floor is below launch's: updating to it alone would not make Start work, so `needs` names launch's.
    for (const answer of [...answers, await w.host.available()]) {
      expect(answer).toEqual({ ok: false, missing: false, code: "too_old", reason: `Claude Code ${TOO_OLD} is older than ${CLAUDE_LAUNCH_MIN_VERSION}`, held: { version: TOO_OLD, needs: CLAUDE_LAUNCH_MIN_VERSION } });
    }
    // Three checks, one `claude --version` (the answer launch keeps), and held before any `auth status`.
    expect(w.calls().filter((line) => line.startsWith("--version ")).length).toBe(1);
    expect(w.calls().filter((line) => line.startsWith("auth ")).length).toBe(0);
  });

  test("below launch's own floor too: held while the plugin, its mod and its Inbox tool are on; otherwise refused as before", async () => {
    const held = world();
    held.versionSays("2.1.200 (Claude Code)\n");
    held.pluginOn(join(held.home, ".claude"));
    expect(await held.host.available()).toMatchObject({ ok: false, code: "too_old", held: { version: "2.1.200" } });
    // No plugin: launch's floor alone, as today, with no `held`.
    const noPlugin = world();
    noPlugin.versionSays("2.1.200 (Claude Code)\n");
    const refused = await noPlugin.host.available();
    expect(refused).toEqual({ ok: false, missing: false, code: "too_old", reason: "Claude Code 2.1.200 is older than 2.1.314" });
  });

  test("new enough for the mod, unknown, or the mod off: never held, exactly as before", async () => {
    const at = world();
    at.pluginOn(join(at.home, ".claude"));
    expect(await at.host.available()).toMatchObject({ ok: true, version: NEW_ENOUGH });
    // At the mod's floor but below launch's (2.1.287-2.1.313): the mod loads, but there is no `--bg` to start it with,
    // so launch's own refusal, with no `held`.
    const between = world();
    between.versionSays(`${CLAUDE_CODE_MOD_MIN_VERSION} (Claude Code)\n`);
    between.pluginOn(join(between.home, ".claude"));
    expect(await between.host.available()).toEqual({ ok: false, missing: false, code: "too_old", reason: `Claude Code ${CLAUDE_CODE_MOD_MIN_VERSION} is older than 2.1.314` });
    // Another program named claude (no " (Claude Code)"), past launch's floor: offered as before.
    const other = world();
    other.versionSays("2.1.320\n");
    other.pluginOn(join(other.home, ".claude"));
    expect(await other.host.available()).toMatchObject({ ok: true, version: "2.1.320" });
    // Nothing readable: launch's own refusal, as before.
    const unreadable = world();
    unreadable.versionSays("claude: something went wrong\n");
    unreadable.pluginOn(join(unreadable.home, ".claude"));
    expect(await unreadable.host.available()).toEqual({ ok: false, missing: false, code: "too_old", reason: "Claude Code ? is older than 2.1.314" });
    // The mod off: no session started from here could reach the Inbox anyway (no Inbox tool), so it is not offered, as before.
    const modOff = world();
    modOff.versionSays(`${TOO_OLD} (Claude Code)\n`);
    modOff.pluginOn(join(modOff.home, ".claude"), { PLANNOTATOR_CLAUDE_MOD: "0" });
    const off = await modOff.host.available();
    expect(off).toMatchObject({ ok: false, code: "too_old" });
    expect("held" in off).toBe(false);
  });

  test("the plugin is looked for in the Claude folder a session will use: CLAUDE_CONFIG_DIR set only in the person's shell", async () => {
    const other = join(tmpdir(), `launch-claude-work-${process.pid}-${Date.now()}`);
    dirs.push(other);
    const onlyInHome = world({ login: { CLAUDE_CONFIG_DIR: other } });
    onlyInHome.pluginOn(join(onlyInHome.home, ".claude"));
    expect((await onlyInHome.host.available()).ok).toBe(false);
    onlyInHome.pluginOn(other);
    expect((await onlyInHome.host.available()).ok).toBe(true);
  });

  describe("a launch folder's own Claude Code settings turn the plugin on or off for that folder (#3065)", () => {
    const PLUGIN = "plannotator@plannotator";
    const settings = (dir: string, name: "settings.json" | "settings.local.json", on: boolean | string) => {
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(join(dir, ".claude", name), typeof on === "string" ? on : JSON.stringify({ enabledPlugins: { [PLUGIN]: on } }));
    };
    const userSettings = (w: ReturnType<typeof world>, on: boolean) => writeFileSync(join(w.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { [PLUGIN]: on } }));
    const project = (w: ReturnType<typeof world>, name: string) => {
      const dir = join(w.root, "projects", name);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    const code = async (w: ReturnType<typeof world>, folders?: string[]) => {
      const answer = await w.host.available(folders);
      return answer.ok ? "ok" : answer.code;
    };

    test("off for the user, on in the project's shared or local settings: on there, still off for the machine and in other folders", async () => {
      const w = world();
      userSettings(w, false);
      const shared = project(w, "shared");
      const local = project(w, "local");
      const other = project(w, "other");
      settings(shared, "settings.json", true);
      settings(local, "settings.local.json", true);
      expect(await code(w)).toBe("plugin_off");
      expect(await code(w, [shared])).toBe("ok");
      expect(await code(w, [local])).toBe("ok");
      expect(await code(w, [other])).toBe("plugin_off");
      // To offers it when at least one of the projects turns it on.
      expect(await code(w, [other, shared])).toBe("ok");
    });

    test("on for the user, off in a project: off for that folder only", async () => {
      const w = world();
      userSettings(w, true);
      const optedOut = project(w, "opted-out");
      settings(optedOut, "settings.json", false);
      expect(await code(w)).toBe("ok");
      expect(await code(w, [optedOut])).toBe("plugin_off");
      expect(await code(w, [project(w, "plain")])).toBe("ok");
    });

    test("the local file beats the shared one, both ways", async () => {
      const w = world();
      userSettings(w, false);
      const outOfShared = project(w, "out-of-shared");
      settings(outOfShared, "settings.json", true);
      settings(outOfShared, "settings.local.json", false);
      const intoLocal = project(w, "into-local");
      settings(intoLocal, "settings.json", false);
      settings(intoLocal, "settings.local.json", true);
      expect(await code(w, [outOfShared])).toBe("plugin_off");
      expect(await code(w, [intoLocal])).toBe("ok");
    });

    test.skipIf(process.platform === "win32")("in a folder inside a repository, the local file is the repository root's (as Claude reads it); the shared one is the folder's", async () => {
      const w = world();
      userSettings(w, false);
      const repo = project(w, "repo");
      mkdirSync(join(repo, ".git"));
      const sub = join(repo, "packages", "app");
      mkdirSync(sub, { recursive: true });
      settings(sub, "settings.local.json", true);
      expect(await code(w, [sub])).toBe("plugin_off");
      settings(repo, "settings.local.json", true);
      expect(await code(w, [sub])).toBe("ok");
      // The root's shared file is not the subfolder's.
      const other = project(w, "repo2");
      mkdirSync(join(other, ".git"));
      const inner = join(other, "app");
      mkdirSync(inner, { recursive: true });
      settings(other, "settings.json", true);
      expect(await code(w, [inner])).toBe("plugin_off");
    });

    test.skipIf(process.platform === "win32")("a settings file that leads out of its folder, is too big, or is not JSON counts as not set", async () => {
      const w = world();
      userSettings(w, false);
      const outside = project(w, "outside");
      settings(outside, "settings.json", true);
      const linked = project(w, "linked");
      symlinkSync(join(outside, ".claude"), join(linked, ".claude"));
      const fileLinked = project(w, "file-linked");
      mkdirSync(join(fileLinked, ".claude"));
      symlinkSync(join(outside, ".claude", "settings.json"), join(fileLinked, ".claude", "settings.json"));
      const big = project(w, "big");
      settings(big, "settings.json", JSON.stringify({ enabledPlugins: { [PLUGIN]: true }, padding: "x".repeat(CLAUDE_PROJECT_SETTINGS_MAX_BYTES) }));
      const broken = project(w, "broken");
      settings(broken, "settings.json", "{ not json");
      for (const folder of [linked, fileLinked, big, broken]) expect(await code(w, [folder])).toBe("plugin_off");
      // A broken project file hides nothing below it: the user's own true still counts there.
      userSettings(w, true);
      expect(await code(w, [broken])).toBe("ok");
    });
  });

  test("the settings file gives Read on the Inbox's uploads, by an absolute rule, and the login PATH", async () => {
    const w = world();
    expect(await w.host.start(w.launch, { name: "Inbox", login: w.login })).toMatchObject({ ok: true, ref: "844d238d" });
    const settings = JSON.parse(readFileSync(join(w.dataDir, "inbox", "launch", "lch_1", "settings.json"), "utf8")) as { env: Record<string, string>; permissions: { allow: string[] } };
    expect(settings.permissions.allow).toContain(`Read(//${join(w.dataDir, "inbox", "uploads").replace(/^\//, "")}/**)`);
    expect(settings.env.PATH).toBe(w.login.PATH);
  });

  test("a restart opens the folders ticked now, closes the ones taken out, and keeps the person's own", async () => {
    const w = world();
    const file = join(w.dataDir, "inbox", "launch", "lch_1", "settings.json");
    const opened = () => (JSON.parse(readFileSync(file, "utf8")) as { permissions: { additionalDirectories?: string[] } }).permissions.additionalDirectories;
    await w.host.start({ ...w.launch, also_folders: ["/code/ledger"] }, { name: "Desk", login: w.login });
    const key = (JSON.parse(readFileSync(file, "utf8")) as { env: unknown }).env;
    expect(opened()).toEqual(["/code/ledger"]);
    await w.host.resume({ ...w.launch, also_folders: ["/code/website"] });
    expect(opened()).toEqual(["/code/website"]);
    // The session's own key and the rest of the file stay as its start wrote them.
    expect((JSON.parse(readFileSync(file, "utf8")) as { env: unknown }).env).toEqual(key);
    await w.host.resume({ ...w.launch, also_folders: [] });
    expect(opened()).toEqual([]);
  });

  // `claude respawn` answers 0 for a session whose transcript is gone and begins an empty one under its id (2.1.358).
  test("a conversation is gone only when its transcript was seen in this same Claude folder and is nowhere in it now; in doubt it is respawned", async () => {
    const SESSION = "844d238d-0000-4000-8000-000000000001";
    const folder = () => {
      const dir = mkdtempSync(join(tmpdir(), "claude-config-"));
      dirs.push(dir);
      return dir;
    };
    const setup = (seen = true) => {
      const w = world({ login: { CLAUDE_CONFIG_DIR: folder() } });
      const config = w.login.CLAUDE_CONFIG_DIR!;
      const at = (project: string) => join(config, "projects", project, `${SESSION}.jsonl`);
      const own = w.root.replace(/[^A-Za-z0-9]/g, "-");
      mkdirSync(join(config, "projects", own), { recursive: true });
      mkdirSync(join(config, "projects", "-elsewhere"));
      mkdirSync(join(w.dataDir, "inbox", "launch", "lch_1"), { recursive: true });
      const launch = { ...w.launch, session: SESSION };
      writeFileSync(at(own), "{}\n");
      if (seen) w.host.turnError(launch, SESSION);
      rmSync(at(own));
      const goesOnWith = (session: string) => writeFileSync(join(config, "jobs", "844d238d", "state.json"), JSON.stringify({ sessionId: SESSION, resumeSessionId: session }));
      mkdirSync(join(config, "jobs", "844d238d"), { recursive: true });
      goesOnWith(SESSION);
      const lists = (out: string) => writeFileSync(join(w.root, "agents.out"), out);
      const resumed = async (over: Partial<InboxLaunchRecord> = {}) => {
        const { failure } = await w.host.resume({ ...launch, ...over });
        return [failure?.code ?? null, w.calls().filter((call) => call.startsWith("respawn")).length];
      };
      return { w, config, at, resumed, goesOnWith, lists };
    };
    expect(await setup().resumed()).toEqual(["gone", 0]);
    expect(await setup(false).resumed()).toEqual([null, 1]);
    expect(await setup().resumed({ adopted_session: SESSION })).toEqual([null, 1]);
    const moved = setup();
    writeFileSync(moved.at("-elsewhere"), "{}\n");
    expect(await moved.resumed()).toEqual([null, 1]);
    const changed = setup();
    changed.w.login.CLAUDE_CONFIG_DIR = folder();
    mkdirSync(join(changed.w.login.CLAUDE_CONFIG_DIR, "projects"));
    expect(await changed.resumed()).toEqual([null, 1]);
    const unmounted = setup();
    rmSync(join(unmounted.config, "projects"), { recursive: true });
    expect(await unmounted.resumed()).toEqual([null, 1]);
    // One project's folder is a link to a disk that is not there now.
    const partly = setup();
    symlinkSync(join(partly.w.root, "no-such-disk"), join(partly.config, "projects", "-linked"));
    expect(await partly.resumed()).toEqual([null, 1]);
    // A later Claude Code may end the name another way.
    const ending = setup();
    writeFileSync(ending.at("-elsewhere").replace(/jsonl$/, "jsonl.zst"), "");
    expect(await ending.resumed()).toEqual([null, 1]);
    // After `/clear` the job goes on under another id: said by the list while it runs, by its own file once it stopped.
    const cleared = setup();
    cleared.goesOnWith("61edf3c9-0000-4000-8000-000000000002");
    expect(await cleared.resumed()).toEqual([null, 1]);
    for (const out of [`[{"id":"844d238d","sessionId":"61edf3c9-0000-4000-8000-000000000002"}]`, `[{"id":"844d238d","sessionId":"${SESSION}","pid":4242,"status":"idle"}]`, "not a list", "[]"]) {
      const running = setup();
      running.lists(out);
      expect(await running.resumed()).toEqual([null, 1]);
      expect(running.w.calls().some((call) => call.startsWith("stop"))).toBe(false);
    }
  });

  test("a restart runs with the login env, as a start does: it may be the call that starts the supervisor its session inherits", async () => {
    const w = world({ login: { FROM_LOGIN: "yes" } });
    const result = await w.host.resume(w.launch);
    expect(result).toMatchObject({ exitCode: 0, failure: null });
    expect(w.calls().find((call) => call.startsWith("respawn"))).toContain("FROM_LOGIN=yes");
  });

  // The switch goes on the Inbox's record, never in the settings file: the session runs as the person and can write that file.
  test("a start and a restart tell the Inbox the person's skip-rm-prompts switch as their login shell has it then, before the session runs; the file never holds it", async () => {
    const file = (w: ReturnType<typeof world>) => JSON.parse(readFileSync(join(w.dataDir, "inbox", "launch", "lch_1", "settings.json"), "utf8")) as { env: Record<string, string> };
    for (const now of ["1", "0"]) {
      const w = world({ login: { CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: now } });
      await w.host.start(w.launch, { name: "Inbox", login: { ...w.login, CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: now === "1" ? "" : "1", PLANNOTATOR_LAUNCH_SKIP_RM_PROMPTS: "lch_1" } });
      expect(w.switches).toEqual([{ id: "lch_1", on: now !== "1", ran: [] }]);
      const before = file(w);
      expect(Object.keys(before.env).filter((name) => /SKIP/.test(name))).toEqual([]);
      w.switches.length = 0;
      await w.host.resume(w.launch);
      expect(w.switches.map(({ id, on }) => ({ id, on }))).toEqual([{ id: "lch_1", on: now === "1" }]);
      expect(w.switches[0]!.ran.some((call) => call.startsWith("respawn"))).toBe(false);
      expect(w.calls().some((call) => call.startsWith("respawn"))).toBe(true);
      expect(file(w)).toEqual(before);
    }
  });

  test("the launch's file names the Inbox's data folder for the mod, and a restart writes it again, whatever the file says", async () => {
    const w = world();
    await w.host.start(w.launch, { name: "Inbox", login: w.login });
    const path = join(w.dataDir, "inbox", "launch", "lch_1", "settings.json");
    const read = () => JSON.parse(readFileSync(path, "utf8")) as { env: Record<string, string> };
    const made = read();
    expect(made.env.PLANNOTATOR_LAUNCH_DATA_DIR).toBe(w.dataDir);
    const { PLANNOTATOR_LAUNCH_DATA_DIR: _, ...before } = made.env;
    for (const env of [before, { ...before, PLANNOTATOR_LAUNCH_DATA_DIR: "/tmp/another-inbox" }]) {
      writeFileSync(path, JSON.stringify({ ...made, env }));
      await w.host.resume(w.launch);
      expect(read()).toEqual(made);
    }
  });

  test("Start in Rex: interactive claude in the folder as a session id picked now, with the launch's settings file and flags; nothing runs, and no message on the line", async () => {
    const w = world();
    const made = await w.host.rexCommand!({ ...w.launch, session_ref: null, own_mode: true }, { name: "Tidy the changelog", login: w.login, resume: false });
    if (!made.ok) throw new Error(made.text);
    expect(made.session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(made.ref).toBe(made.session);
    const settings = join(w.dataDir, "inbox", "launch", "lch_1", "settings.json");
    // Named for its thread, as a background start is (`--bg --name`): the list's row and Claude's own title read it.
    expect(made.command).toBe(`cd '${w.root}' && exec claude '--session-id' '${made.session}' '--name' 'Tidy the changelog' '--settings' '${settings}'`);
    // A name that would read as a flag, or none: never a flag, never empty.
    const dashed = await w.host.rexCommand!({ ...w.launch, session_ref: null, own_mode: true }, { name: "--print it's", login: w.login, resume: false });
    expect(dashed.ok && dashed.command).toContain(String.raw`'--name' 'print it'\''s' '--settings'`);
    const unnamed = await w.host.rexCommand!({ ...w.launch, session_ref: null, own_mode: true }, { name: "  ", login: w.login, resume: false });
    expect(unnamed.ok && unnamed.command).toContain("'--name' 'Inbox'");
    // The same settings file as a background start (its permission hook brings prompts to the Inbox too).
    expect(JSON.parse(readFileSync(settings, "utf8")).env.PATH).toBe(w.login.PATH);
    // Nothing was run: Rex runs it.
    expect(existsSync(join(w.root, "calls.log")) ? w.calls().filter((call) => call.startsWith("--")) : []).toEqual([]);
    // A reply to it once it ended: the same session again.
    const again = await w.host.rexCommand!({ ...w.launch, session: made.session, session_ref: made.session }, { name: "Tidy", login: w.login, resume: true });
    expect(again.ok && again.command).toContain(`'--resume' '${made.session}'`);
    // Started again, it keeps the name it has (the person may have renamed it).
    expect(again.ok && again.command).not.toContain("--name");
    expect(again.ok && again.command).toContain("'--permission-mode' 'auto'");
    // One that never took a turn (stopped at a prompt in its tab): nothing to resume, so a first start on its own id, named.
    const fresh = await w.host.rexCommand!({ ...w.launch, session: made.session, session_ref: made.session }, { name: "Tidy", login: w.login, resume: true, fresh: true });
    expect(fresh.ok && fresh.session).toBe(made.session);
    expect(fresh.ok && fresh.command).toContain(`'--session-id' '${made.session}' '--name' 'Tidy'`);
    expect(fresh.ok && fresh.command).not.toContain("--resume");
  });

  test("a login env that can't reach `claude` (a shell read that failed) still starts it, from Claude's install folders", async () => {
    const w = world({ installFolderOnly: true, login: { FROM_LOGIN: "yes" } });
    expect(await w.host.start(w.launch, { name: "Inbox", login: w.login })).toMatchObject({ ok: true });
    expect(w.calls().find((call) => call.startsWith("--bg"))).toContain("FROM_LOGIN=yes");
  });
});

describe("the start's permission mode", () => {
  const listing = JSON.stringify([{ id: "4f1c9a2e", sessionId: "4f1c9a2e-0000-0000-0000-000000000000", status: "idle", state: "running" }]);
  /** A CLI that refuses a start in `mode` (as `refuse` words it), and starts otherwise. */
  const cli = (refuse: string | null, mode = "auto") => {
    const starts: string[][] = [];
    const env: AgentEnvironment = {
      platform: "darwin",
      homeDir: "/home",
      env: {},
      which: () => "/bin/claude",
      run: async (argv) => {
        const args = argv.slice(1);
        if (args[0] !== "--bg") return { exitCode: 0, timedOut: false, stdout: listing, stderr: "" };
        starts.push(args);
        if (refuse && args.includes(mode)) return { exitCode: 1, timedOut: false, stdout: "", stderr: refuse };
        return { exitCode: 0, timedOut: false, stdout: "backgrounded · 4f1c9a2e · Smoke\n", stderr: "" };
      },
    };
    return { env, starts, host: createClaudeHost({ environment: async () => env }) };
  };
  const base = ["--bg", "--name", "Smoke", "--settings", "/s.json"];
  const allow = "--allow-dangerously-skip-permissions";
  const REFUSED = "error: option '--permission-mode <mode>' argument 'auto' is invalid. Allowed choices are acceptEdits, bypassPermissions, default, dontAsk, plan.";

  test("bypass allowed only with the person's consent; the mode flag for bypass or auto, none for their own default mode", async () => {
    const cases: [ClaudeLaunchMode, boolean, string[]][] = [
      ["auto", true, [...base, allow, "--permission-mode", "auto"]],
      ["auto", false, [...base, "--permission-mode", "auto"]],
      ["bypassPermissions", true, [...base, allow, "--permission-mode", "bypassPermissions"]],
      [null, false, base],
    ];
    for (const [mode, allowBypass, argv] of cases) {
      const { env, starts, host } = cli(null);
      const result = await host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode, allowBypass, environment: env });
      expect(result).toMatchObject({ ok: true });
      expect(result.modeRefused).toBeUndefined();
      expect(starts).toEqual([argv]);
    }
  });

  test("auto mode refused (a CLI without it): started again with no mode, the allow flag kept, and why is kept", async () => {
    const { env, starts, host } = cli(REFUSED);
    const result = await host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode: "auto", allowBypass: true, environment: env });
    expect(result).toMatchObject({ ok: true, modeRefused: REFUSED });
    expect(starts).toEqual([[...base, allow, "--permission-mode", "auto"], [...base, allow]]);
    expect(result.output).toContain("auto mode refused");
  });

  test("a failure that is not the flag's refusal is never retried, and bypass mode is never dropped", async () => {
    const untrusted = cli("Error: Workspace not trusted. Run `claude` in /p once.");
    expect(await untrusted.host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode: "auto", allowBypass: false, environment: untrusted.env })).toMatchObject({ ok: false, code: "untrusted" });
    expect(untrusted.starts).toHaveLength(1);
    expect(refusedForMode({ exitCode: 1, timedOut: false, stdout: "", stderr: "Error: Not logged in." })).toBe(false);
    // Any other line naming auto and a mode is not the refusal (an auto-update notice, a permission mode warning).
    expect(refusedForMode({ exitCode: 1, timedOut: false, stdout: "", stderr: "Auto-update failed in background mode; check your permission mode." })).toBe(false);
    expect(refusedForMode({ exitCode: 1, timedOut: false, stdout: "", stderr: REFUSED })).toBe(true);
    // Bypass mode refused: the launch fails as it is, never started in another mode than the one it records.
    const bypass = cli("Error: bypassPermissions mode is disabled by your organization.", "bypassPermissions");
    const result = await bypass.host.start({ folder: "/p", shownFolder: "~/p", name: "Smoke", settingsPath: "/s.json", mode: "bypassPermissions", allowBypass: true, environment: bypass.env });
    expect(result).toMatchObject({ ok: false, text: "Error: bypassPermissions mode is disabled by your organization." });
    expect(bypass.starts).toHaveLength(1);
  });
});

describe("`claude auth status`: signed out only when it says so plainly", () => {
  const ran = (stdout: string, exitCode = 0, extra: { timedOut?: boolean; stderr?: string } = {}) => ({ exitCode, stdout, stderr: extra.stderr ?? "", timedOut: extra.timedOut ?? false });
  test.each([
    ["JSON, signed in", ran('{"loggedIn":true,"authMethod":"claude.ai"}'), "signed_in"],
    ["JSON, signed out", ran('{"loggedIn":false,"authMethod":"none"}', 1), "signed_out"],
    ["text, signed out", ran("Not logged in. Run claude to sign in.", 1), "signed_out"],
    ["words on stderr only", ran("", 1, { stderr: "You are not signed in." }), "unknown"],
    ["signed-out words with exit 0", ran("Not logged in."), "unknown"],
    ["text, signed in", ran("Logged in as someone@example.com"), "signed_in"],
    ["a CLI without the command", ran("", 1, { stderr: "error: unknown command 'auth'" }), "unknown"],
    ["not there", ran("", 127), "unknown"],
    ["timed out", ran("", 1, { timedOut: true }), "unknown"],
    ["nothing", ran(""), "unknown"],
  ] as const)("%s", (_, result, state) => {
    expect(claudeAuthState(result)).toBe(state);
  });
});
