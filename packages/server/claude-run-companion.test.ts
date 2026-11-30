import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureRunCompanion, resetRunCompanionScheduleForTest, RUN_COMPANION_MARKER, RUN_COMPANION_EVERY_MS, scheduleRunCompanionCheck, type RunCompanionOptions } from "./claude-run-companion";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";

/** A Claude Code that records every call; `plugin list --json` answers from `plugins`, install adds to it. */
function fakeClaude(input: { version?: string; plugins?: { id: string; scope: string }[]; staleMarketplace?: boolean; installFails?: boolean; noClaude?: boolean; slowMs?: number } = {}) {
  const calls: { argv: string[]; env: Record<string, string> }[] = [];
  const plugins = [...(input.plugins ?? [])];
  let stale = input.staleMarketplace ?? false;
  const ok = (stdout = ""): AgentRunResult => ({ exitCode: 0, timedOut: false, stdout, stderr: "" });
  const environment: AgentEnvironment = {
    platform: "darwin",
    homeDir: "/home/charlie",
    env: { PATH: "/fake/bin", CLAUDECODE: "1", HOME: "/home/charlie" },
    which: (command) => (command === "claude" && !input.noClaude ? "/fake/bin/claude" : null),
    run: async (argv, options) => {
      calls.push({ argv: argv.slice(1), env: { ...(options.env ?? {}) } });
      if (input.slowMs) await new Promise((resolve) => setTimeout(resolve, input.slowMs));
      const args = argv.slice(1).join(" ");
      if (args === "--version") return ok(`${input.version ?? "2.1.330"} (Claude Code)\n`);
      if (args === "plugin list --json") return ok(JSON.stringify(plugins));
      if (args === "plugin marketplace update plannotator") {
        stale = false;
        return ok("updated");
      }
      if (args.startsWith("plugin install plannotator-run@plannotator")) {
        if (stale) return { exitCode: 1, timedOut: false, stdout: "", stderr: 'Plugin "plannotator-run" not found in marketplace "plannotator".' };
        if (input.installFails) return { exitCode: 1, timedOut: false, stdout: "", stderr: "network" };
        plugins.push({ id: "plannotator-run@plannotator", scope: "user" });
        return ok("installed");
      }
      return { exitCode: 2, timedOut: false, stdout: "", stderr: `unexpected ${args}` };
    },
  };
  return { environment, calls, commands: () => calls.map((call) => call.argv.join(" ")) };
}

const MAIN = { id: "plannotator@plannotator", scope: "user" };
let dirs: string[] = [];
function options(claude: ReturnType<typeof fakeClaude>, extra: Partial<RunCompanionOptions> = {}): RunCompanionOptions {
  const dataDir = mkdtempSync(join(tmpdir(), "run-companion-"));
  dirs.push(dataDir);
  // The switches as a person's own machine has them (this suite itself runs under the sandbox).
  return { dataDir, environment: () => claude.environment, env: {}, checksOn: () => true, now: () => 1_000_000_000, ...extra };
}

afterEach(() => {
  dirs = [];
  resetRunCompanionScheduleForTest();
});

describe("Plannotator adds the plannotator-run plugin by itself (Claude Code 2.1.326+, main plugin installed for the user)", () => {
  test("main installed, companion absent: --version, plugin list, then the user-scope install, CLAUDECODE cleared", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json", "plugin install plannotator-run@plannotator --scope user"]);
    for (const call of claude.calls) expect(call.env.CLAUDECODE).toBeUndefined();
    expect(claude.calls[0]!.env.PATH).toBe("/fake/bin");
  });

  test("a stale marketplace copy: one marketplace update, then the install", async () => {
    const claude = fakeClaude({ plugins: [MAIN], staleMarketplace: true });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    expect(claude.commands().slice(2)).toEqual(["plugin install plannotator-run@plannotator --scope user", "plugin marketplace update plannotator", "plugin install plannotator-run@plannotator --scope user"]);
  });

  test.each([
    ["Claude Code below 2.1.326", { version: "2.1.325" }],
    ["an older minor", { version: "2.0.999" }],
    ["not Claude Code's version line", { version: "garbage" }],
  ])("%s: nothing runs after --version", async (_name, input) => {
    const claude = fakeClaude({ ...input, plugins: [MAIN] });
    expect(await ensureRunCompanion(options(claude))).toBe("old-or-unknown-claude");
    expect(claude.commands()).toEqual(["--version"]);
  });

  test("2.1.326 itself and a later minor take it", async () => {
    for (const version of ["2.1.326", "2.2.0"]) {
      const claude = fakeClaude({ version, plugins: [MAIN] });
      expect(await ensureRunCompanion(options(claude))).toBe("installed");
    }
  });

  test("no claude on PATH: nothing runs", async () => {
    const claude = fakeClaude({ noClaude: true });
    expect(await ensureRunCompanion(options(claude))).toBe("no-claude");
    expect(claude.calls).toEqual([]);
  });

  test.each([
    ["not installed", []],
    ["installed only for a project", [{ id: "plannotator@plannotator", scope: "project" }]],
  ])("the main plugin %s: never installs", async (_name, plugins) => {
    const claude = fakeClaude({ plugins });
    expect(await ensureRunCompanion(options(claude))).toBe("no-main-plugin");
    expect(claude.commands()).toEqual(["--version", "plugin list --json"]);
  });

  test("the companion already there (any scope): nothing installed", async () => {
    const claude = fakeClaude({ plugins: [MAIN, { id: "plannotator-run@plannotator", scope: "project" }] });
    expect(await ensureRunCompanion(options(claude))).toBe("already-installed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json"]);
  });

  test("an install that fails is silent and is not tried again the same day; the next day it is", async () => {
    const claude = fakeClaude({ plugins: [MAIN], installFails: true });
    const first = options(claude);
    expect(await ensureRunCompanion(first)).toBe("failed");
    const marker = JSON.parse(readFileSync(join(first.dataDir, RUN_COMPANION_MARKER), "utf-8"));
    expect(marker).toEqual({ checkedAt: 1_000_000_000, outcome: "failed" });
    const before = claude.calls.length;
    expect(await ensureRunCompanion({ ...first, now: () => 1_000_000_000 + RUN_COMPANION_EVERY_MS - 1 })).toBe("checked-recently");
    expect(claude.calls.length).toBe(before);
    expect(await ensureRunCompanion({ ...first, now: () => 1_000_000_000 + RUN_COMPANION_EVERY_MS })).toBe("failed");
  });

  test("a fresh marker: no call at all", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), JSON.stringify({ checkedAt: 1_000_000_000 - 1000 }));
    expect(await ensureRunCompanion(opts)).toBe("checked-recently");
    expect(claude.calls).toEqual([]);
  });

  test.each([
    ["the test sandbox", { env: { PLANNOTATOR_TEST_SANDBOX: "1" } }],
    ["bun test", { env: { NODE_ENV: "test" } }],
    ["PLANNOTATOR_UPDATE_CHECK=0", { env: { PLANNOTATOR_UPDATE_CHECK: "0" } }],
    ["PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE=1", { env: { PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE: "1" } }],
    ["updateCheck: false", { checksOn: () => false }],
    ["skipInstall.claudePlugin / --skip-claude-plugin", { skipClaudePlugin: () => true }],
  ] as const)("off under %s: no call, no marker", async (_name, extra) => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude, extra as Partial<RunCompanionOptions>);
    expect(await ensureRunCompanion(opts)).toBe("off");
    expect(claude.calls).toEqual([]);
    expect(existsSync(join(opts.dataDir, RUN_COMPANION_MARKER))).toBe(false);
  });

  test("the hook is never held: the schedule returns at once and runs later", async () => {
    const claude = fakeClaude({ plugins: [MAIN], slowMs: 50 });
    const opts = options(claude);
    const started = performance.now();
    scheduleRunCompanionCheck(opts);
    expect(performance.now() - started).toBeLessThan(20);
    expect(claude.calls).toEqual([]);
    for (let spin = 0; spin < 40 && claude.calls.length < 3; spin += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(claude.commands()).toEqual(["--version", "plugin list --json", "plugin install plannotator-run@plannotator --scope user"]);
  });

  test("the schedule itself is off under the sandbox: nothing is queued", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    scheduleRunCompanionCheck(options(claude, { env: { PLANNOTATOR_TEST_SANDBOX: "1" } }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(claude.calls).toEqual([]);
  });
});
