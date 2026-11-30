import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureRunCompanion,
  forgetRunCompanion,
  resetRunCompanionFromCliForTest,
  RUN_COMPANION_CLAIM,
  RUN_COMPANION_COMMAND,
  RUN_COMPANION_EVERY_MS,
  RUN_COMPANION_MARKER,
  startRunCompanionFromCli,
  type RunCompanionFromCliOptions,
  type RunCompanionOptions,
  type RunCompanionOutcome,
} from "./claude-run-companion";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";

/** The fake's home folder: inside a temp folder made here and resolved once, so no key depends on this host's `/home`. */
const FAKE_HOME = join(realpathSync(mkdtempSync(join(tmpdir(), "run-companion-home-"))), "charlie");
mkdirSync(FAKE_HOME);

/** A Claude Code that records every call; `plugin list --json` answers from `plugins`, install adds to it. */
function fakeClaude(input: { version?: string; versionOutput?: string; plugins?: { id: string; scope: string; enabled?: boolean; installedAt?: string }[]; staleMarketplace?: boolean; staleMessage?: string; installFails?: boolean; installError?: string; noClaude?: boolean; slowMs?: number; platform?: AgentEnvironment["platform"]; env?: Record<string, string> } = {}) {
  const calls: { argv: string[]; env: Record<string, string>; cwd?: string }[] = [];
  const plugins = [...(input.plugins ?? [])];
  let stale = input.staleMarketplace ?? false;
  const ok = (stdout = ""): AgentRunResult => ({ exitCode: 0, timedOut: false, stdout, stderr: "" });
  const environment: AgentEnvironment = {
    platform: input.platform ?? "darwin",
    homeDir: FAKE_HOME,
    env: input.env ?? { PATH: "/fake/bin", CLAUDECODE: "1", HOME: FAKE_HOME },
    which: (command) => (command === "claude" && !input.noClaude ? "/fake/bin/claude" : null),
    run: async (argv, options) => {
      calls.push({ argv: argv.slice(1), env: { ...(options.env ?? {}) }, cwd: options.cwd });
      if (input.slowMs) await new Promise((resolve) => setTimeout(resolve, input.slowMs));
      const args = argv.slice(1).join(" ");
      if (args === "--version") return ok(input.versionOutput ?? `${input.version ?? "2.1.330"} (Claude Code)\n`);
      if (args === "plugin list --json") return ok(JSON.stringify(plugins));
      if (args === "plugin marketplace update plannotator") {
        stale = false;
        return ok("updated");
      }
      if (args.startsWith("plugin install plannotator-run@plannotator")) {
        if (stale) return { exitCode: 1, timedOut: false, stdout: "", stderr: input.staleMessage ?? 'Plugin "plannotator-run" not found in marketplace "plannotator".' };
        if (input.installFails) return { exitCode: 1, timedOut: false, stdout: "", stderr: input.installError ?? "network" };
        plugins.push({ id: "plannotator-run@plannotator", scope: "user" });
        return ok("installed");
      }
      return { exitCode: 2, timedOut: false, stdout: "", stderr: `unexpected ${args}` };
    },
  };
  return { environment, calls, plugins, commands: () => calls.map((call) => call.argv.join(" ")) };
}

/** The main plugin's user record as `plugin list --json` prints it (installedAt: kept by an update, new on a reinstall). */
const INSTALLED_AT = "2026-11-01T10:00:00.000Z";
const MAIN = { id: "plannotator@plannotator", scope: "user", installedAt: INSTALLED_AT };
/** The fake's Claude Code config folder (no CLAUDE_CONFIG_DIR: ~/.claude), as the marker keys it. */
const HOME_FOLDER = join(FAKE_HOME, ".claude");
const markerOf = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, RUN_COMPANION_MARKER), "utf-8"));
let dirs: string[] = [];
function options(claude: ReturnType<typeof fakeClaude>, extra: Partial<RunCompanionOptions> = {}): RunCompanionOptions {
  const dataDir = mkdtempSync(join(tmpdir(), "run-companion-"));
  dirs.push(dataDir);
  // The switches as a person's own machine has them (this suite itself runs under the sandbox).
  return { dataDir, environment: () => claude.environment, env: {}, checksOn: () => true, now: () => 1_000_000_000, ...extra };
}

afterEach(() => {
  dirs = [];
  resetRunCompanionFromCliForTest();
});

describe("Plannotator adds the plannotator-run plugin by itself (Claude Code 2.1.326+, main plugin installed for the user)", () => {
  test("main installed, companion absent: --version, plugin list, then the user-scope install, CLAUDECODE cleared", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json", "plugin install plannotator-run@plannotator --scope user"]);
    for (const call of claude.calls) expect(call.env.CLAUDECODE).toBeUndefined();
    expect(claude.calls[0]!.env.PATH).toBe("/fake/bin");
    // From the home folder, never the project the hook runs in.
    for (const call of claude.calls) expect(call.cwd).toBe(FAKE_HOME);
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

  test.each([
    ["a wrapper's own line first, then Claude Code's", "Now using node v22.1.0\n2.1.330 (Claude Code)\n", "installed"],
    ["CRLF line ends", "\r\n2.1.330 (Claude Code)\r\n", "installed"],
    ["only a node version line", "v22.1.0\n", "old-or-unknown-claude"],
    ["a bare x.y.z with no (Claude Code)", "2.1.330\n", "old-or-unknown-claude"],
    ["an old Claude Code after a wrapper's line", "Now using node v22.1.0\n2.1.325 (Claude Code)\n", "old-or-unknown-claude"],
  ])("--version printing %s", async (_name, versionOutput, outcome) => {
    const claude = fakeClaude({ versionOutput, plugins: [MAIN] });
    expect(await ensureRunCompanion(options(claude))).toBe(outcome as RunCompanionOutcome);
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

  test.each([
    ["for the user", "user"],
    ["with no scope printed", undefined],
  ])("the companion already there %s: nothing installed", async (_name, scope) => {
    const claude = fakeClaude({ plugins: [MAIN, { id: "plannotator-run@plannotator", ...(scope ? { scope } : {}) } as { id: string; scope: string }] });
    expect(await ensureRunCompanion(options(claude))).toBe("already-installed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json"]);
  });

  test.each(["project", "local"])("the companion only at %s scope: installed for the user, and this folder is not recorded as seen before that", async (scope) => {
    const claude = fakeClaude({ plugins: [MAIN, { id: "plannotator-run@plannotator", scope }] });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json", "plugin install plannotator-run@plannotator --scope user"]);
    // The install failing: an entry for this folder could only come from counting the project/local row as seen.
    const failing = fakeClaude({ plugins: [MAIN, { id: "plannotator-run@plannotator", scope }], installFails: true });
    const opts = options(failing);
    expect(await ensureRunCompanion(opts)).toBe("failed");
    expect(markerOf(opts.dataDir).companionSeenIn).toBeUndefined();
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

  test("two processes starting together: the day is claimed once", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    const outcomes = await Promise.all([ensureRunCompanion(opts), ensureRunCompanion(opts)]);
    expect(outcomes.sort()).toEqual(["checked-recently", "installed"]);
    expect(claude.commands().filter((command) => command.startsWith("plugin install"))).toHaveLength(1);
  });

  test("a claim another process holds right now: nothing runs; one left by a process that died: taken over", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    const claim = join(opts.dataDir, RUN_COMPANION_CLAIM);
    writeFileSync(claim, "");
    expect(await ensureRunCompanion(opts)).toBe("checked-recently");
    expect(claude.calls).toEqual([]);
    const old = (Date.now() - 5 * 60_000) / 1000;
    utimesSync(claim, old, old);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    expect(existsSync(claim)).toBe(false);
  });
});

describe("a person's own removal of plannotator-run is respected", () => {
  const nextDay = (opts: RunCompanionOptions, days: number) => ({ ...opts, now: () => 1_000_000_000 + days * RUN_COMPANION_EVERY_MS });
  const removeCompanion = (claude: ReturnType<typeof fakeClaude>) => {
    const at = claude.plugins.findIndex((plugin) => plugin.id === "plannotator-run@plannotator");
    if (at >= 0) claude.plugins.splice(at, 1);
  };

  test.each([
    ["installed by the check", [MAIN]],
    ["found already there (the installer added it)", [MAIN, { id: "plannotator-run@plannotator", scope: "user" }]],
  ])("%s, then removed: never installed again", async (_name, plugins) => {
    const claude = fakeClaude({ plugins });
    const opts = options(claude);
    expect(await ensureRunCompanion(opts)).toMatch(/^(installed|already-installed)$/);
    removeCompanion(claude);
    const installsBefore = claude.commands().filter((command) => command.startsWith("plugin install")).length;
    expect(await ensureRunCompanion(nextDay(opts, 1))).toBe("left-removed");
    expect(await ensureRunCompanion(nextDay(opts, 2))).toBe("left-removed");
    expect(claude.commands().filter((command) => command.startsWith("plugin install")).length).toBe(installsBefore);
  });

  test("an install that failed is not a removal: tried again the next day", async () => {
    const claude = fakeClaude({ plugins: [MAIN], installFails: true });
    const opts = options(claude);
    expect(await ensureRunCompanion(opts)).toBe("failed");
    expect(await ensureRunCompanion(nextDay(opts, 1))).toBe("failed");
    expect(claude.commands().filter((command) => command.startsWith("plugin install"))).toHaveLength(2);
  });

  test("`plannotator uninstall` forgets it, and so does the main plugin being gone: a later install adds it again", async () => {
    for (const forget of ["uninstall", "main plugin gone"] as const) {
      const claude = fakeClaude({ plugins: [MAIN] });
      const opts = options(claude);
      expect(await ensureRunCompanion(opts)).toBe("installed");
      removeCompanion(claude);
      if (forget === "uninstall") {
        forgetRunCompanion(opts.dataDir);
      } else {
        claude.plugins.splice(0, claude.plugins.length);
        expect(await ensureRunCompanion(nextDay(opts, 1))).toBe("no-main-plugin");
        claude.plugins.push(MAIN);
      }
      expect(await ensureRunCompanion(nextDay(opts, 2))).toBe("installed");
    }
  });

  test("the installers' record counts: this folder's entry set by an installer, the main plugin the same install, the companion gone: left removed", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    // Byte for byte what install.sh writes.
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), `{"companionSeenIn":{"${HOME_FOLDER}":{"seen":true,"mainInstalledAt":"${INSTALLED_AT}"}}}\n`);
    expect(await ensureRunCompanion(opts)).toBe("left-removed");
    expect(claude.commands()).toEqual(["--version", "plugin list --json"]);
    expect(markerOf(opts.dataDir).companionSeenIn).toEqual({ [HOME_FOLDER]: { seen: true, mainInstalledAt: INSTALLED_AT } });
  });

  test("`plannotator uninstall` also gives back the day: an install right after is picked up at once", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    removeCompanion(claude);
    forgetRunCompanion(opts.dataDir);
    expect(JSON.parse(readFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), "utf-8"))).toEqual({ outcome: "installed" });
    expect(await ensureRunCompanion({ ...opts, now: () => 1_000_000_000 + 60_000 })).toBe("installed");
  });
});

describe("the companion is installed once per Claude Code config folder: a removal is remembered per folder and per install of the main plugin", () => {
  const nextDay = (opts: RunCompanionOptions, days: number) => ({ ...opts, now: () => 1_000_000_000 + days * RUN_COMPANION_EVERY_MS });
  const installs = (claude: ReturnType<typeof fakeClaude>) => claude.commands().filter((command) => command.startsWith("plugin install")).length;

  test("seen in profile A; a second profile (CLAUDE_CONFIG_DIR B) with the main plugin: the companion IS installed there, and both entries stay", async () => {
    const profileB = realpathSync(mkdtempSync(join(tmpdir(), "run-companion-profile-b-")));
    const a = fakeClaude({ plugins: [MAIN] });
    const optsA = options(a);
    expect(await ensureRunCompanion(optsA)).toBe("installed");
    const b = fakeClaude({ plugins: [{ ...MAIN, installedAt: "2026-11-20T08:00:00.000Z" }], env: { PATH: "/fake/bin", HOME: FAKE_HOME, CLAUDE_CONFIG_DIR: profileB } });
    expect(await ensureRunCompanion(nextDay({ ...optsA, environment: () => b.environment }, 1))).toBe("installed");
    expect(installs(b)).toBe(1);
    expect(markerOf(optsA.dataDir).companionSeenIn).toEqual({
      [HOME_FOLDER]: { seen: true, mainInstalledAt: INSTALLED_AT },
      [profileB]: { seen: true, mainInstalledAt: "2026-11-20T08:00:00.000Z" },
    });
  });

  test("CLAUDE_CONFIG_DIR through a symlink keys by the real folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "run-companion-link-")));
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "link"));
    const viaLink = fakeClaude({ plugins: [MAIN], env: { PATH: "/fake/bin", HOME: FAKE_HOME, CLAUDE_CONFIG_DIR: join(root, "link") } });
    const opts = options(viaLink);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    expect(Object.keys(markerOf(opts.dataDir).companionSeenIn)).toEqual([join(root, "real")]);
    // Removed, then checked through the real path: the same folder, so it stays removed.
    const direct = fakeClaude({ plugins: [MAIN], env: { PATH: "/fake/bin", HOME: FAKE_HOME, CLAUDE_CONFIG_DIR: join(root, "real") } });
    expect(await ensureRunCompanion(nextDay({ ...opts, environment: () => direct.environment }, 1))).toBe("left-removed");
  });

  test("the main plugin uninstalled and installed again (a new installedAt): the companion comes back", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    claude.plugins.splice(0, claude.plugins.length, { ...MAIN, installedAt: "2026-11-25T09:30:00.000Z" });
    expect(await ensureRunCompanion(nextDay(opts, 1))).toBe("installed");
    expect(installs(claude)).toBe(2);
    expect(markerOf(opts.dataDir).companionSeenIn).toEqual({ [HOME_FOLDER]: { seen: true, mainInstalledAt: "2026-11-25T09:30:00.000Z" } });
  });

  test("an older marker's single companionSeen flag: no entry for any folder, so the companion is installed", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), '{"checkedAt":1,"companionSeen":true}\n');
    expect(await ensureRunCompanion(opts)).toBe("installed");
    expect(markerOf(opts.dataDir)).toEqual({ checkedAt: 1_000_000_000, outcome: "installed", companionSeenIn: { [HOME_FOLDER]: { seen: true, mainInstalledAt: INSTALLED_AT } } });
  });

  test.each([
    ["not JSON", "{oops"],
    ["a list", "[1,2]"],
    ["null", "null"],
    ["entries not an object", '{"companionSeenIn":"yes"}'],
    ["an entry that is a boolean", `{"companionSeenIn":{"${HOME_FOLDER}":true}}`],
    ["an entry with no mainInstalledAt", `{"companionSeenIn":{"${HOME_FOLDER}":{"seen":true}}}`],
    ["an entry not seen", `{"companionSeenIn":{"${HOME_FOLDER}":{"seen":false,"mainInstalledAt":"${INSTALLED_AT}"}}}`],
    ["a folder named __proto__", '{"companionSeenIn":{"__proto__":{"seen":true,"mainInstalledAt":"x"}}}'],
  ])("a marker that is %s: no crash, the companion is installed", async (_name, text) => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), text);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    expect(markerOf(opts.dataDir).companionSeenIn[HOME_FOLDER]).toEqual({ seen: true, mainInstalledAt: INSTALLED_AT });
  });

  test("the main plugin gone from one folder forgets only that folder's entry", async () => {
    const claude = fakeClaude({ plugins: [] });
    const opts = options(claude);
    const other = { seen: true, mainInstalledAt: INSTALLED_AT };
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), JSON.stringify({ companionSeenIn: { "/other/profile": other, [HOME_FOLDER]: other } }));
    expect(await ensureRunCompanion(opts)).toBe("no-main-plugin");
    expect(markerOf(opts.dataDir).companionSeenIn).toEqual({ "/other/profile": other });
  });

  test("`plannotator uninstall` forgets every folder's entry and the day", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "run-companion-"));
    const entry = { seen: true, mainInstalledAt: INSTALLED_AT };
    writeFileSync(join(dataDir, RUN_COMPANION_MARKER), JSON.stringify({ checkedAt: 5, outcome: "installed", companionSeenIn: { "/a": entry, "/b": entry } }));
    forgetRunCompanion(dataDir);
    expect(markerOf(dataDir)).toEqual({ outcome: "installed" });
  });
});

describe("the main plugin disabled by the person", () => {
  test("`enabled: false` (as `claude plugin list --json` prints it after `claude plugin disable`): nothing installed, the record kept", async () => {
    const claude = fakeClaude({ plugins: [{ ...MAIN, enabled: false }] });
    const opts = options(claude);
    const seenIn = { [HOME_FOLDER]: { seen: true, mainInstalledAt: INSTALLED_AT } };
    writeFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), JSON.stringify({ companionSeenIn: seenIn }));
    expect(await ensureRunCompanion(opts)).toBe("main-plugin-disabled");
    expect(claude.commands()).toEqual(["--version", "plugin list --json"]);
    expect(markerOf(opts.dataDir).companionSeenIn).toEqual(seenIn);
  });

  test("`enabled: true` installs as before", async () => {
    const claude = fakeClaude({ plugins: [{ ...MAIN, enabled: true }] });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
  });
});

describe("what the check runs and logs", () => {
  test.each([
    ["does not exist in", 'Plugin "plannotator-run" does not exist in marketplace "plannotator"'],
    ["unknown to", "Error: unknown plugin plannotator-run in marketplace plannotator"],
  ])("an install whose output says the plugin is %s the marketplace: one marketplace update, then the install", async (_name, staleMessage) => {
    const claude = fakeClaude({ plugins: [MAIN], staleMarketplace: true, staleMessage });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    expect(claude.commands().slice(2)).toEqual(["plugin install plannotator-run@plannotator --scope user", "plugin marketplace update plannotator", "plugin install plannotator-run@plannotator --scope user"]);
  });

  test.each([
    ["with ESC", "\u001b[31mblocked\u001b[0m"],
    ["of several parameters", "\u001b[1;31mblocked\u001b[22;39m"],
  ])("a failure logs one line of why: the output's last line, colour sequences %s and control characters stripped, 120 characters at most", async (_name, coloured) => {
    const lines: string[] = [];
    const long = `Error: ${coloured} by your organisation's plugin allowlist ${"x".repeat(200)}`;
    const claude = fakeClaude({ plugins: [MAIN], installFails: true, installError: `Installing...\n${long}\n\n` });
    expect(await ensureRunCompanion(options(claude, { log: (line) => lines.push(line) }))).toBe("failed");
    expect(lines).toHaveLength(1);
    const reason = lines[0]!.slice("plannotator-run: failed: ".length);
    expect(reason.startsWith("Error: blocked by your organisation's plugin allowlist xxx")).toBe(true);
    expect(reason).toHaveLength(120);
    expect(lines[0]).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  test("ordinary text that looks like a colour code without its ESC is kept in the logged reason", async () => {
    const lines: string[] = [];
    const claude = fakeClaude({ plugins: [MAIN], installFails: true, installError: "\u001b[31mError:\u001b[0m gave up after [5m] retries" });
    expect(await ensureRunCompanion(options(claude, { log: (line) => lines.push(line) }))).toBe("failed");
    expect(lines).toEqual(["plannotator-run: failed: Error: gave up after [5m] retries"]);
  });

  test("the marker is written whole: no temp file is left in the data dir", async () => {
    const claude = fakeClaude({ plugins: [MAIN] });
    const opts = options(claude);
    expect(await ensureRunCompanion(opts)).toBe("installed");
    forgetRunCompanion(opts.dataDir);
    expect(readdirSync(opts.dataDir)).toEqual([RUN_COMPANION_MARKER]);
  });

  test("on Windows CLAUDECODE is cleared whatever its case", async () => {
    const claude = fakeClaude({ plugins: [MAIN], platform: "win32", env: { Path: "C:\\fake", ClaudeCode: "1", USERPROFILE: "C:\\Users\\charlie" } });
    expect(await ensureRunCompanion(options(claude))).toBe("installed");
    for (const call of claude.calls) expect(Object.keys(call.env).map((key) => key.toUpperCase())).not.toContain("CLAUDECODE");
    expect(claude.calls[0]!.env.Path).toBe("C:\\fake");
  });
});

describe("the CLI starts it in a detached child, only for a Claude Code session of a released build", () => {
  const CLAUDE_SESSION = { CLAUDECODE: "1" };
  function cliOptions(extra: Partial<RunCompanionFromCliOptions> = {}) {
    const claude = fakeClaude({ plugins: [MAIN] });
    const started: { argv: string[]; cwd: string }[] = [];
    const opts: RunCompanionFromCliOptions = {
      ...options(claude),
      env: CLAUDE_SESSION,
      version: "0.29.9",
      invocation: { binary: "/opt/plannotator", entry: "" },
      start: (argv, spawnOptions) => void started.push({ argv, cwd: spawnOptions.cwd }),
      ...extra,
    };
    return { opts, started, claude };
  }

  test("a Claude Code session (CLAUDECODE, or the mod's tag): one child of this binary, the day claimed, nothing run here", () => {
    for (const env of [CLAUDE_SESSION, { PLANNOTATOR_SESSION_TAG: "claude-code:sess-1" }]) {
      resetRunCompanionFromCliForTest();
      const { opts, started, claude } = cliOptions({ env });
      const before = performance.now();
      expect(startRunCompanionFromCli(opts)).toBe(true);
      expect(performance.now() - before).toBeLessThan(50);
      expect(started.map((start) => start.argv)).toEqual([["/opt/plannotator", RUN_COMPANION_COMMAND]]);
      expect(claude.calls).toEqual([]);
      expect(JSON.parse(readFileSync(join(opts.dataDir, RUN_COMPANION_MARKER), "utf-8")).checkedAt).toBe(1_000_000_000);
      // A second CLI the same day: no child.
      resetRunCompanionFromCliForTest();
      expect(startRunCompanionFromCli({ ...opts, start: () => { throw new Error("started twice") } })).toBe(false);
    }
  });

  test.each([
    ["a Codex, OpenCode, Pi or Gemini session (no Claude Code marks)", { env: { CODEX_HOME: "/x" } }],
    ["another agent's session tag", { env: { PLANNOTATOR_SESSION_TAG: "opencode:abc" } }],
    ["a dev run from source (no released version)", { version: "0.0.0-dev" }],
    ["no version at all", { version: undefined }],
    ["update checks off", { env: { ...CLAUDE_SESSION, PLANNOTATOR_UPDATE_CHECK: "0" } }],
    ["the installers' opt-out", { skipClaudePlugin: () => true }],
  ] as const)("%s: no child, no marker", (_name, extra) => {
    const { opts, started } = cliOptions(extra as Partial<RunCompanionFromCliOptions>);
    expect(startRunCompanionFromCli(opts)).toBe(false);
    expect(started).toEqual([]);
    expect(existsSync(join(opts.dataDir, RUN_COMPANION_MARKER))).toBe(false);
  });

  // The real spawn path: a parent that starts the child and exits at once (as every CLI mode ends in process.exit),
  // a harmless fake `claude` whose install takes a second. Nothing may reach the parent's streams, and the child
  // must finish the install after the parent is gone.
  test("the child outlives the CLI and finishes the install; nothing reaches the CLI's stdout or stderr", async () => {
    const root = mkdtempSync(join(tmpdir(), "run-companion-spawn-"));
    const bin = join(root, "bin");
    const home = join(root, "home");
    const dataDir = join(root, "data");
    mkdirSync(bin);
    mkdirSync(home);
    const log = join(root, "claude-calls.log");
    const done = join(root, "install-done");
    writeFileSync(
      join(bin, "claude"),
      [
        "#!/bin/sh",
        `echo "$PWD|$*" >> '${log}'`,
        'case "$*" in',
        '  "--version") echo "2.1.330 (Claude Code)" ;;',
        `  "plugin list --json") echo '[{"id":"plannotator@plannotator","scope":"user","installedAt":"${INSTALLED_AT}"}]' ;;`,
        `  "plugin install plannotator-run@plannotator --scope user") sleep 1; echo ok > '${done}' ;;`,
        "  *) exit 2 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "claude"), 0o755);
    const moduleUrl = new URL("./claude-run-companion.ts", import.meta.url).pathname;
    const agentsUrl = new URL("./inbox-agents.ts", import.meta.url).pathname;
    const child = join(root, "child.ts");
    writeFileSync(
      child,
      [
        `import { runClaimedRunCompanion } from ${JSON.stringify(moduleUrl)};`,
        `import { createAgentEnvironmentFor } from ${JSON.stringify(agentsUrl)};`,
        `const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: process.env.HOME!, env: process.env });`,
        `await runClaimedRunCompanion({ dataDir: ${JSON.stringify(dataDir)}, environment: () => environment, env: {}, checksOn: () => true });`,
        "process.exit(0);",
        "",
      ].join("\n"),
    );
    const parent = join(root, "parent.ts");
    writeFileSync(
      parent,
      [
        `import { startRunCompanionFromCli } from ${JSON.stringify(moduleUrl)};`,
        `const started = startRunCompanionFromCli({ dataDir: ${JSON.stringify(dataDir)}, environment: () => { throw new Error("not here"); }, checksOn: () => true,`,
        `  env: process.env, version: "0.29.9", invocation: { binary: process.execPath, entry: ${JSON.stringify(child)} } });`,
        `if (!started) process.exitCode = 3;`,
        "process.exit();",
        "",
      ].join("\n"),
    );
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, CLAUDECODE: "1", PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9" };
    const run = Bun.spawn([process.execPath, parent], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
    // The parent is gone; the install is still running.
    expect(existsSync(done)).toBe(false);
    for (let spin = 0; spin < 100 && !existsSync(done); spin += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(done)).toBe(true);
    for (let spin = 0; spin < 40; spin += 1) {
      if (existsSync(join(dataDir, RUN_COMPANION_MARKER)) && readFileSync(join(dataDir, RUN_COMPANION_MARKER), "utf-8").includes("installed")) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(JSON.parse(readFileSync(join(dataDir, RUN_COMPANION_MARKER), "utf-8"))).toMatchObject({
      outcome: "installed",
      companionSeenIn: { [join(realpathSync(home), ".claude")]: { seen: true, mainInstalledAt: INSTALLED_AT } },
    });
    // Every claude call ran from the home folder.
    const calls = readFileSync(log, "utf-8").trim().split("\n");
    expect(calls.map((line) => line.split("|")[1])).toEqual(["--version", "plugin list --json", "plugin install plannotator-run@plannotator --scope user"]);
    for (const line of calls) expect([home, realpathSync(home)]).toContain(line.split("|")[0]!);
  }, 20_000);
});
