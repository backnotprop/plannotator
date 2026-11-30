/**
 * Plannotator adds the companion Claude Code plugin `plannotator-run` (apps/hook-run) by itself, so nobody has to
 * know it exists. The installers add it on an install or update; this is the third point, for someone who never runs
 * either again (Claude Code updated past 2.1.326 after Plannotator was installed, or an installer's plugin step
 * failed): the `plannotator` CLI on each session it registers (apps/hook/server/index.ts, beside
 * scheduleAutoUpdateCheck) and the Inbox on its Claude Code version read (inbox-claude-code-floor.ts).
 *
 * At most once a day per data dir (a marker written before anything runs, whatever the outcome: a failure is tried
 * again the next day, never in a loop), never awaited by a hook, silent (one update.log line), and off where update
 * checks are off (PLANNOTATOR_UPDATE_CHECK=0 or `updateCheck: false`), under a test (PLANNOTATOR_TEST_SANDBOX,
 * NODE_ENV=test), and where the person stopped the installers from touching the Claude Code plugin
 * (PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE, `skipInstall.claudePlugin`, `--skip-claude-plugin`).
 *
 * What it runs, with the same `claude` the Inbox asks its version (the environment's PATH), CLAUDECODE cleared as
 * the installers clear it (a run started from a Claude Code session inherits it, and it marks a nested Claude Code):
 *   1. `claude --version`: below 2.1.326, or not a Claude Code version, and nothing else runs (Claude Code before
 *      2.1.326 refuses the companion's hook).
 *   2. `claude plugin list --json`: only when `plannotator@plannotator` is installed for the user and
 *      `plannotator-run@plannotator` is not (in any scope) does it go on.
 *   3. `claude plugin install plannotator-run@plannotator --scope user`; when the marketplace copy does not know the
 *      companion yet, `claude plugin marketplace update plannotator` once, then the install again.
 * Never an uninstall, never another scope, never when the main plugin is not installed for the user. The plugin
 * loads at Claude Code's next start.
 *
 * The Pi server has none of this: Pi is not Claude Code.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, resolveUpdateCheck } from "@plannotator/shared/config";
import { readInstallFlags, updateLog } from "@plannotator/shared/update-check";
import type { AgentEnvironment } from "./inbox-agents";

export const CLAUDE_MAIN_PLUGIN_ID = "plannotator@plannotator";
export const CLAUDE_RUN_COMPANION_ID = "plannotator-run@plannotator";
/** Claude Code before this refuses the companion's `tool.run` hook (the installers' CLAUDE_RUN_PLUGIN_MIN_CLAUDE). */
export const CLAUDE_RUN_COMPANION_MIN_CLAUDE: readonly [number, number, number] = [2, 1, 326];
export const RUN_COMPANION_MARKER = "claude-run-companion.json";
export const RUN_COMPANION_EVERY_MS = 24 * 60 * 60 * 1000;
const VERSION_TIMEOUT_MS = 20_000;
const LIST_TIMEOUT_MS = 60_000;
/** A plugin command reaches the marketplace's git: the installers' 11 minutes is too long for a background step. */
const PLUGIN_TIMEOUT_MS = 5 * 60_000;

export type RunCompanionOutcome =
  | "off"
  | "checked-recently"
  | "no-claude"
  | "old-or-unknown-claude"
  | "no-main-plugin"
  | "already-installed"
  | "installed"
  | "failed";

export interface RunCompanionOptions {
  dataDir: string;
  /** Where `claude` is found and run (the Inbox's version environment; the CLI's own). */
  environment: () => AgentEnvironment | Promise<AgentEnvironment>;
  /** The switches (default: this process's environment). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Automatic update checks are on (`resolveUpdateCheck(loadConfig())`). */
  checksOn: () => boolean;
  /** The installers' Claude Code plugin opt-out from config.json or a remembered install flag. */
  skipClaudePlugin?: () => boolean;
  now?: () => number;
  log?: (line: string) => void;
}

const isOn = (value: string | undefined) => /^(1|true|yes)$/i.test((value ?? "").trim());
const isOff = (value: string | undefined) => /^(0|false|no|off|disabled)$/i.test((value ?? "").trim());

/** Off for this process: a test or sandbox, or update checks or the installers' plugin step switched off by env. */
export function runCompanionOffByEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return !!env.PLANNOTATOR_TEST_SANDBOX || env.NODE_ENV === "test" || isOff(env.PLANNOTATOR_UPDATE_CHECK) || isOn(env.PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE);
}

/** `x.y.z (Claude Code)` at or above the companion's floor; anything else (another program, no answer) is not. */
export function claudeTakesCompanion(versionLine: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+) \(Claude Code\)/.exec(versionLine.trim());
  if (!match) return false;
  const have = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let i = 0; i < 3; i += 1) if (have[i] !== CLAUDE_RUN_COMPANION_MIN_CLAUDE[i]) return have[i]! > CLAUDE_RUN_COMPANION_MIN_CLAUDE[i]!;
  return true;
}

/** From `claude plugin list --json`: the main plugin installed for the user, and the companion in any scope. */
export function readPluginList(stdout: string): { main: boolean; companion: boolean } | null {
  let list: unknown;
  try {
    list = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const rows = list.filter((row): row is { id?: unknown; scope?: unknown } => !!row && typeof row === "object");
  return {
    main: rows.some((row) => row.id === CLAUDE_MAIN_PLUGIN_ID && (row.scope === "user" || row.scope === undefined)),
    companion: rows.some((row) => row.id === CLAUDE_RUN_COMPANION_ID),
  };
}

/** Checked within the last day (a marker from the future counts as old). */
function checkedRecently(dataDir: string, now: number): boolean {
  try {
    const at = (JSON.parse(readFileSync(join(dataDir, RUN_COMPANION_MARKER), "utf-8")) as { checkedAt?: unknown }).checkedAt;
    return typeof at === "number" && now >= at && now - at < RUN_COMPANION_EVERY_MS;
  } catch {
    return false;
  }
}

function writeMarker(dataDir: string, checkedAt: number, outcome?: RunCompanionOutcome): boolean {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, RUN_COMPANION_MARKER), `${JSON.stringify({ checkedAt, ...(outcome ? { outcome } : {}) })}\n`);
    return true;
  } catch {
    return false;
  }
}

/** One check (see the file's comment). Never throws; the outcome is for the log and the tests. */
export async function ensureRunCompanion(options: RunCompanionOptions): Promise<RunCompanionOutcome> {
  const env = options.env ?? process.env;
  if (runCompanionOffByEnv(env)) return "off";
  try {
    if (!options.checksOn() || options.skipClaudePlugin?.()) return "off";
  } catch {
    return "off";
  }
  const now = (options.now ?? Date.now)();
  if (checkedRecently(options.dataDir, now)) return "checked-recently";
  // The day is spent before anything runs: a failure, a hang or a crash is tried again tomorrow, never in a loop.
  if (!writeMarker(options.dataDir, now)) return "off";
  const outcome = await attempt(options).catch((): RunCompanionOutcome => "failed");
  writeMarker(options.dataDir, now, outcome);
  try {
    options.log?.(`plannotator-run: ${outcome}`);
  } catch {}
  return outcome;
}

async function attempt(options: RunCompanionOptions): Promise<RunCompanionOutcome> {
  const e = await options.environment();
  const claude = e.which("claude");
  if (!claude) return "no-claude";
  // CLAUDECODE cleared, as the installers do: `cleanEnv` with the environment's own variables minus that one.
  const runEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(e.env)) if (value !== undefined && key !== "CLAUDECODE") runEnv[key] = value;
  const run = (args: string[], timeoutMs: number) => e.run([claude, ...args], { timeoutMs, env: runEnv, cleanEnv: true });

  const version = await run(["--version"], VERSION_TIMEOUT_MS);
  const line = version.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  if (version.timedOut || version.exitCode !== 0 || !claudeTakesCompanion(line)) return "old-or-unknown-claude";

  const listed = await run(["plugin", "list", "--json"], LIST_TIMEOUT_MS);
  const plugins = listed.timedOut || listed.exitCode !== 0 ? null : readPluginList(listed.stdout);
  if (!plugins) return "failed";
  if (!plugins.main) return "no-main-plugin";
  if (plugins.companion) return "already-installed";

  const install = () => run(["plugin", "install", CLAUDE_RUN_COMPANION_ID, "--scope", "user"], PLUGIN_TIMEOUT_MS);
  let installed = await install();
  if (!installed.timedOut && installed.exitCode !== 0 && /not found in marketplace/i.test(`${installed.stdout}\n${installed.stderr}`)) {
    const updated = await run(["plugin", "marketplace", "update", "plannotator"], PLUGIN_TIMEOUT_MS);
    if (updated.timedOut || updated.exitCode !== 0) return "failed";
    installed = await install();
  }
  return !installed.timedOut && installed.exitCode === 0 ? "installed" : "failed";
}

/**
 * The options both callers use: the switches from config.json (`updateCheck`, `skipInstall.claudePlugin`) and the
 * installers' remembered `--skip-claude-plugin`, the log line to update.log.
 */
export function runCompanionOptions(dataDir: string, environment: RunCompanionOptions["environment"]): RunCompanionOptions {
  return {
    dataDir,
    environment,
    checksOn: () => resolveUpdateCheck(loadConfig()),
    skipClaudePlugin: () => loadConfig().skipInstall?.claudePlugin === true || readInstallFlags(dataDir).flags.includes("skip-claude-plugin"),
    log: (line) => updateLog(line, dataDir, "claude-plugin"),
  };
}

let scheduled = false;

/**
 * Fire and forget, once per process: returns at once, runs on a later unref'd tick (never holding a finished CLI
 * open), and swallows every failure.
 */
export function scheduleRunCompanionCheck(options: RunCompanionOptions): void {
  if (scheduled) return;
  if (runCompanionOffByEnv(options.env ?? process.env)) return;
  scheduled = true;
  const timer = setTimeout(() => {
    void ensureRunCompanion(options).catch(() => undefined);
  }, 0);
  (timer as { unref?: () => void }).unref?.();
}

/** Tests only: let the next schedule run. */
export function resetRunCompanionScheduleForTest(): void {
  scheduled = false;
}
