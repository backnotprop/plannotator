/**
 * The Inbox's Claude Code calls in a systemd scope of their own (Linux, in a unit other than a login session), so the
 * shared supervisor one of them starts outlives the Inbox's unit. No test runs systemctl or the real systemd-run: the
 * cgroup is given, and systemd-run is a recording runner or a stand-in script on a temp PATH.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPANDING_SYSTEMD_RUN, HOSTILE_WORDS } from "../../apps/hook/hooks/mod/testing/fake-systemd-run";
import { createAgentEnvironmentFor, type AgentEnvironment, type AgentRunResult } from "./inbox-agents";
import { createClaudeHost } from "./inbox-launch-claude";
import { runInOwnScope, SCOPE_WORKER } from "./systemd-own-scope";

// /proc/self/cgroup (cgroup v2) for the start-at-login unit, a scope an Inbox restart made, and a login session.
const LOGIN_UNIT = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/plannotator-inbox.service\n";
const RESTART_SCOPE = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-r4f1c.scope\n";
const LOGIN_SESSION = "0::/user.slice/user-1000.slice/session-3.scope\n";
const SYSTEMD_RUN = "/usr/bin/systemd-run";
const LISTING = JSON.stringify([{ id: "4f1c9a2e", sessionId: "4f1c9a2e-0000-0000-0000-000000000000", status: "idle", state: "running" }]);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-claude-scope-"));
  roots.push(root);
  return root;
};

type Call = { argv: readonly string[]; options: Parameters<AgentEnvironment["run"]>[1] };

/**
 * A recording environment. `systemdRun`: where systemd-run is (null: not installed); `scope`: what it does with the
 * command, "starts" (the worker makes its marker and the command runs: the command's own answer) or "fails" (exit 1
 * before the exec, as with no user manager to ask).
 */
function recording(o: { systemdRun: string | null; scope?: "starts" | "fails" }) {
  const calls: Call[] = [];
  const answer = (first: string | undefined): AgentRunResult => ({ exitCode: 0, timedOut: false, stdout: first === "--bg" ? "backgrounded · 4f1c9a2e · Smoke\n" : LISTING, stderr: "" });
  const env: AgentEnvironment = {
    platform: "linux",
    homeDir: "/home/ada",
    env: {},
    which: (command) => (command === "claude" ? "/bin/claude" : command === "systemd-run" ? o.systemdRun : null),
    run: async (argv, options) => {
      calls.push({ argv, options });
      if (argv[0] !== SYSTEMD_RUN) return answer(argv[1]);
      if (o.scope === "fails") return { exitCode: 1, timedOut: false, stdout: "", stderr: "Failed to connect to bus: No medium found\n" };
      writeFileSync(options.env!.PLANNOTATOR_SCOPE_ARG_0!, "");
      return answer(options.env!.PLANNOTATOR_SCOPE_ARG_2);
    },
  };
  return { env, calls };
}

/** Every call a host makes: a start (`--bg`, then the listing), a status read, stop, respawn, rm, help. */
async function everyCall(env: AgentEnvironment, scope?: { markerDir: string; cgroup: string | null }, log?: (line: string) => void) {
  const host = createClaudeHost({ environment: async () => env, files: () => env, log: log ?? (() => {}), ...(scope ? { scope } : {}) });
  const started = await host.start({ folder: "/p/$HOME a$$b", shownFolder: "~/p", name: "Smoke ${HOME}", settingsPath: "/s.json", mode: "auto", allowBypass: false, environment: env });
  await host.agents();
  await host.stop("4f1c9a2e");
  await host.respawn("4f1c9a2e", env);
  await host.rm("4f1c9a2e");
  await host.help();
  return started;
}

describe("where the Inbox's Claude Code calls run", () => {
  test("outside a stoppable unit (a login session, another OS, an unreadable cgroup, no systemd-run) every call is byte for byte what it was", async () => {
    const before = recording({ systemdRun: SYSTEMD_RUN });
    await everyCall(before.env);
    expect(before.calls.map((c) => c.argv[1])).toEqual(["--bg", "agents", "agents", "stop", "respawn", "rm", "--help"]);
    const markerDir = tempRoot();
    for (const [cgroup, systemdRun] of [[LOGIN_SESSION, SYSTEMD_RUN], [null, SYSTEMD_RUN], ["", SYSTEMD_RUN], [LOGIN_UNIT, null]] as const) {
      const now = recording({ systemdRun });
      await everyCall(now.env, { markerDir, cgroup });
      expect(now.calls).toEqual(before.calls);
    }
  });

  test("in the start-at-login unit or a restart's scope every call that may start the supervisor runs through systemd-run --user --scope", async () => {
    for (const cgroup of [LOGIN_UNIT, RESTART_SCOPE]) {
      const plain = recording({ systemdRun: SYSTEMD_RUN });
      await everyCall(plain.env);
      const markerDir = tempRoot();
      const scoped = recording({ systemdRun: SYSTEMD_RUN, scope: "starts" });
      const started = await everyCall(scoped.env, { markerDir, cgroup });
      expect(started.ok).toBe(true);
      // One run per call: nothing ran twice.
      expect(scoped.calls).toHaveLength(plain.calls.length);
      scoped.calls.forEach((call, i) => {
        const was = plain.calls[i]!;
        if (was.argv[1] === "--help") {
          expect(call).toEqual(was);
          return;
        }
        expect(call.argv).toEqual([SYSTEMD_RUN, "--user", "--scope", "--quiet", "--collect", "--", "/bin/sh", "-c", SCOPE_WORKER, "plannotator-scope"]);
        // The command's words (claude and its argv, after the marker) travel only in the env, never on systemd-run's command line.
        const env = call.options.env!;
        const words = Array.from({ length: Number(env.PLANNOTATOR_SCOPE_ARGC) }, (_, n) => env[`PLANNOTATOR_SCOPE_ARG_${n}`]);
        expect(words[0]!.startsWith(join(markerDir, ".scope-started-"))).toBe(true);
        expect(words.slice(1)).toEqual([...was.argv]);
        const { env: _scopeEnv, ...rest } = call.options;
        expect(rest).toEqual(was.options);
        expect(rest.killGroup).toBe(false);
      });
      // Each marker is removed once its call answered.
      expect(readdirSync(markerDir)).toEqual([]);
    }
  });

  test("a systemd-run that exits before the command ran falls back to the plain call, told once", async () => {
    const plain = recording({ systemdRun: SYSTEMD_RUN });
    await everyCall(plain.env);
    const failing = recording({ systemdRun: SYSTEMD_RUN, scope: "fails" });
    const lines: string[] = [];
    const started = await everyCall(failing.env, { markerDir: tempRoot(), cgroup: LOGIN_UNIT }, (line) => lines.push(line));
    expect(started.ok).toBe(true);
    // Every scoped try is followed by the call exactly as before.
    expect(failing.calls.filter((c) => c.argv[0] !== SYSTEMD_RUN)).toEqual(plain.calls);
    expect(failing.calls.filter((c) => c.argv[0] === SYSTEMD_RUN)).toHaveLength(plain.calls.length - 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("systemd-run exited 1");
  });
});

describe.skipIf(process.platform === "win32")("a real run through a stand-in systemd-run", () => {
  /** A stand-in `claude` that records its argv and any PLANNOTATOR_SCOPE_ name left in its env, prints, and exits 3. */
  function world(systemdRun: "expanding" | "fails") {
    const root = tempRoot();
    const bin = join(root, "bin");
    mkdirSync(bin);
    const markerDir = join(root, "data a$$b ${HOME}", "inbox");
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(join(root, "systemd-run.js"), EXPANDING_SYSTEMD_RUN);
    const fake = { expanding: 'exec "$FAKE_BUN" "$FAKE_SYSTEMD_RUN" "$@"', fails: 'echo called >> "$FAKE_CALLS"; exit 1' }[systemdRun];
    writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\n${fake}\n`);
    chmodSync(join(bin, "systemd-run"), 0o755);
    const claude = join(root, "claude.js");
    writeFileSync(claude, [
      "const { appendFileSync } = require('node:fs')",
      "const leaked = Object.keys(process.env).filter((k) => k.startsWith('PLANNOTATOR_SCOPE_'))",
      "appendFileSync(process.env.FAKE_RECORD, JSON.stringify({ argv: process.argv.slice(2), leaked }) + '\\n')",
      "process.stdout.write('backgrounded · 4f1c9a2e · Smoke\\n')",
      "process.exit(3)",
    ].join("\n"));
    const record = join(root, "record");
    const calls = join(root, "calls");
    const env = createAgentEnvironmentFor({
      platform: process.platform,
      homeDir: root,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FAKE_BUN: process.execPath, FAKE_SYSTEMD_RUN: join(root, "systemd-run.js"), FAKE_CALLS: calls, FAKE_RECORD: record },
    });
    const run = () => runInOwnScope(env, [process.execPath, claude, ...HOSTILE_WORDS], { timeoutMs: 30_000, killGroup: false, cwd: root }, { cgroup: LOGIN_UNIT, markerDir });
    const records = () => readFileSync(record, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { argv: string[]; leaked: string[] });
    const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
    return { run, records, calls: () => lines(calls), markerDir };
  }

  test("the command runs once in the scope, its words byte for byte past systemd-run's expansion, its output and exit code its own", async () => {
    const w = world("expanding");
    const result = await w.run();
    expect(w.calls()).toEqual(["called"]);
    expect(w.records()).toEqual([{ argv: [...HOSTILE_WORDS], leaked: [] }]);
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe("backgrounded · 4f1c9a2e · Smoke\n");
    expect(readdirSync(w.markerDir)).toEqual([]);
  });

  test("a systemd-run that fails runs the command once, plainly", async () => {
    const w = world("fails");
    const result = await w.run();
    expect(w.calls()).toEqual(["called"]);
    expect(w.records()).toEqual([{ argv: [...HOSTILE_WORDS], leaked: [] }]);
    expect(result.exitCode).toBe(3);
  });
});
