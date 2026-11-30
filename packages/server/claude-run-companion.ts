/**
 * Plannotator adds the companion Claude Code plugin `plannotator-run` (apps/hook-run) by itself, so nobody has to
 * know it exists. The installers add it on an install or update; this is the third point, for someone who never runs
 * either again (Claude Code updated past 2.1.326 after Plannotator was installed, or an installer's plugin step
 * failed): the `plannotator` CLI on each session it registers (apps/hook/server/index.ts, beside
 * scheduleAutoUpdateCheck) and the Inbox on its Claude Code version read (inbox-claude-code-floor.ts).
 *
 * At most once a day per data dir: the day is claimed with an exclusive create (two processes starting together run
 * it once) and spent before anything runs, whatever the outcome; an install that failed or was cut short is tried
 * again the next day, which lists first. Never awaited by a hook, silent (one update.log line), and off where update
 * checks are off (PLANNOTATOR_UPDATE_CHECK=0 or `updateCheck: false`), under a test (PLANNOTATOR_TEST_SANDBOX,
 * NODE_ENV=test), and where the person stopped the installers from touching the Claude Code plugin
 * (PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE, `skipInstall.claudePlugin`, `--skip-claude-plugin`).
 *
 * The CLI starts it only inside a Claude Code session (CLAUDECODE, or the mod's `claude-code:` session tag), only as
 * a released build (no dev or source run, as scheduleAutoUpdateCheck), and runs it in a detached child of its own
 * binary (the internal `claude-run-companion` subcommand): its own process group, no stdio, unref'd, so the CLI's
 * `process.exit` neither waits for it nor kills it. The Inbox, which stays up, runs it in process.
 *
 * The companion is installed once per Claude Code config folder (CLAUDE_CONFIG_DIR, else ~/.claude), so the marker
 * keeps one entry per folder: once a check has seen the companion installed there (it installed it, or found it), the
 * entry holds the main plugin's `installedAt` at that time. A later check that finds it gone, with the main plugin
 * still that same install, leaves it gone: the person removed it. Another folder, a main plugin installed again since
 * (a new `installedAt`), or a marker with no entry for the folder: never installed there, so it is installed. Finding
 * the main plugin gone forgets the folder's entry, and `plannotator uninstall` forgets them all (forgetRunCompanion).
 *
 * What it runs, from the home folder (never a project's settings in view), with the same `claude` the Inbox asks
 * its version (the environment's PATH), CLAUDECODE cleared as the installers clear it (a run started from a Claude
 * Code session inherits it, and it marks a nested Claude Code):
 *   1. `claude --version`: below 2.1.326, or not a Claude Code version, and nothing else runs (Claude Code before
 *      2.1.326 refuses the companion's hook).
 *   2. `claude plugin list --json`: only when `plannotator@plannotator` is installed for the user and enabled, and
 *      `plannotator-run@plannotator` is not installed for the user (a project or local row does not count) does it go on.
 *   3. `claude plugin install plannotator-run@plannotator --scope user`; when the marketplace copy does not know the
 *      companion yet, `claude plugin marketplace update plannotator` once, then the install again.
 * Never an uninstall, never another scope, never when the main plugin is not installed for the user or the person
 * disabled it. The plugin loads at Claude Code's next start. A failure logs one sanitized line of why.
 *
 * The installers keep the same marker's `companionSeenIn` entries by the same rule (they read this folder's entry
 * before installing and set it after), so a companion the person removed stays removed whichever of them added it.
 *
 * The Pi server has none of this: Pi is not Claude Code.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveUpdateCheck } from "@plannotator/shared/config";
import { parseStableVersion, readInstallFlags, updateLog } from "@plannotator/shared/update-check";
import { claudeConfigDir, type AgentEnvironment } from "./inbox-agents";
import { realish } from "./inbox-restart";

export const CLAUDE_MAIN_PLUGIN_ID = "plannotator@plannotator";
export const CLAUDE_RUN_COMPANION_ID = "plannotator-run@plannotator";
/** Claude Code before this refuses the companion's `tool.run` hook (the installers' CLAUDE_RUN_PLUGIN_MIN_CLAUDE). */
export const CLAUDE_RUN_COMPANION_MIN_CLAUDE: readonly [number, number, number] = [2, 1, 326];
export const RUN_COMPANION_MARKER = "claude-run-companion.json";
/** Held only while a process claims the day (create, re-read, write the marker, remove). */
export const RUN_COMPANION_CLAIM = "claude-run-companion.claim";
export const RUN_COMPANION_EVERY_MS = 24 * 60 * 60 * 1000;
/** A claim this old was left by a process that died inside those few steps. */
const CLAIM_STALE_MS = 60_000;
/** The CLI's internal subcommand the detached child runs (unknown-subcommand.ts lists it). */
export const RUN_COMPANION_COMMAND = "claude-run-companion";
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
  | "main-plugin-disabled"
  | "already-installed"
  | "left-removed"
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

/**
 * From `claude plugin list --json`: the main plugin installed for the user and enabled, installed for the user but
 * disabled (each row's `enabled` is `false` after `claude plugin disable`, Claude Code 2.1.287 to 2.1.330), the
 * companion installed for the user, and that user row's `installedAt` (the registry's, printed by 2.1.287 to 2.1.330).
 */
export function readPluginList(stdout: string): { main: boolean; mainDisabled: boolean; companion: boolean; mainInstalledAt: string | null } | null {
  let list: unknown;
  try {
    list = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const rows = list.filter((row): row is { id?: unknown; scope?: unknown; enabled?: unknown; installedAt?: unknown } => !!row && typeof row === "object");
  // User scope (or none printed) only, as the installers read the user record: a project or local row is not the user's.
  const forUser = (row: { scope?: unknown }) => row.scope === "user" || row.scope === undefined;
  const mainRows = rows.filter((row) => row.id === CLAUDE_MAIN_PLUGIN_ID && forUser(row));
  const mainRow = mainRows.find((row) => row.enabled !== false);
  const main = !!mainRow;
  return {
    main,
    mainDisabled: !main && mainRows.length > 0,
    companion: rows.some((row) => row.id === CLAUDE_RUN_COMPANION_ID && forUser(row)),
    mainInstalledAt: typeof mainRow?.installedAt === "string" && mainRow.installedAt ? mainRow.installedAt : null,
  };
}

/**
 * One line of why a command failed, for update.log: its output's last non-empty line, no colour sequences (removed
 * whole, before the control characters, so ordinary text such as `[5m]` stays), no control characters, 120 at most.
 */
export function failureReason(result: { timedOut: boolean; exitCode: number | null; stdout: string; stderr: string }): string {
  if (result.timedOut) return "timed out";
  for (const text of [result.stderr, result.stdout]) {
    const line = text
      .split(/\r?\n/)
      .map((l) =>
        l
          .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
          .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
          .trim(),
      )
      .filter(Boolean)
      .at(-1);
    if (line) return line.slice(0, 120);
  }
  return `exit ${result.exitCode}`;
}

/** The install's output says the marketplace copy does not know the companion (the installers' pattern). */
function unknownToMarketplace(output: string): boolean {
  return output.split(/\r?\n/).some((line) => /marketplace/i.test(line) && /not found|not exist|no such|unknown/i.test(line));
}

/**
 * One Claude Code config folder's entry: the companion was seen installed there while the main plugin's user record
 * had this `installedAt` (Claude Code keeps it through `plugin update` and sets it anew on an uninstall and install).
 */
export interface RunCompanionSeen {
  seen: true;
  mainInstalledAt: string;
}

/**
 * The marker: when the day was spent, what came of it, and per Claude Code config folder (its real path, lower case
 * on Windows: runCompanionFolderKey) whether the companion was seen installed there. The installers read and write
 * the same `companionSeenIn` entries, compact, keys and fields in this order. An older marker's `companionSeen: true`
 * (one flag for every folder) is not read: no entry for any folder.
 */
interface RunCompanionMarker {
  checkedAt?: number;
  outcome?: RunCompanionOutcome;
  companionSeenIn?: Record<string, RunCompanionSeen>;
}

/** Claude Code's config folder (CLAUDE_CONFIG_DIR, else ~/.claude) as the marker keys it: its real path. */
export function runCompanionFolderKey(e: Pick<AgentEnvironment, "env" | "homeDir" | "platform">): string {
  const folder = realish(claudeConfigDir(e as AgentEnvironment));
  return e.platform === "win32" ? folder.toLowerCase() : folder;
}

/** The well-formed entries only; anything else in the marker reads as never seen. */
function readSeenIn(value: unknown): Record<string, RunCompanionSeen> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).flatMap(([folder, entry]): [string, RunCompanionSeen][] => {
    const seen = entry as { seen?: unknown; mainInstalledAt?: unknown } | null;
    return seen && typeof seen === "object" && seen.seen === true && typeof seen.mainInstalledAt === "string" && seen.mainInstalledAt
      ? [[folder, { seen: true, mainInstalledAt: seen.mainInstalledAt }]]
      : [];
  });
  // Object.fromEntries defines each key as its own property: a folder named "__proto__" is only a key.
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function seenEntry(marker: RunCompanionMarker, folder: string): RunCompanionSeen | undefined {
  return marker.companionSeenIn && Object.hasOwn(marker.companionSeenIn, folder) ? marker.companionSeenIn[folder] : undefined;
}

function readMarker(dataDir: string): RunCompanionMarker {
  try {
    const value = JSON.parse(readFileSync(join(dataDir, RUN_COMPANION_MARKER), "utf-8")) as Record<string, unknown>;
    if (!value || typeof value !== "object") return {};
    const seenIn = readSeenIn(value.companionSeenIn);
    return {
      ...(typeof value.checkedAt === "number" ? { checkedAt: value.checkedAt } : {}),
      ...(typeof value.outcome === "string" ? { outcome: value.outcome as RunCompanionOutcome } : {}),
      ...(seenIn ? { companionSeenIn: seenIn } : {}),
    };
  } catch {
    return {};
  }
}

/** Written whole to a temp file in the data dir, then renamed over the marker: a reader never sees half of it. */
function writeMarker(dataDir: string, marker: RunCompanionMarker): boolean {
  const temp = join(dataDir, `${RUN_COMPANION_MARKER}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(temp, `${JSON.stringify(marker)}\n`);
    renameSync(temp, join(dataDir, RUN_COMPANION_MARKER));
    return true;
  } catch {
    try {
      unlinkSync(temp);
    } catch {}
    return false;
  }
}

/** Checked within the last day (a marker from the future counts as old). */
function checkedRecently(marker: RunCompanionMarker, now: number): boolean {
  const at = marker.checkedAt;
  return typeof at === "number" && now >= at && now - at < RUN_COMPANION_EVERY_MS;
}

/**
 * Claim today's check: an exclusive create of the claim file, the marker read again under it, the day spent, the
 * claim removed. Two processes starting together: one claims it, the other finds the claim or the spent day.
 */
export function claimRunCompanionDay(dataDir: string, now: number): "claimed" | "checked-recently" | "off" {
  if (checkedRecently(readMarker(dataDir), now)) return "checked-recently";
  const claim = join(dataDir, RUN_COMPANION_CLAIM);
  let fd: number;
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    fd = openSync(claim, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") return "off";
    // Another process is claiming it now, or one died between its create and its removal.
    try {
      if (Date.now() - statSync(claim).mtimeMs < CLAIM_STALE_MS) return "checked-recently";
      const aside = `${claim}.${process.pid}.${Math.random().toString(36).slice(2)}`;
      renameSync(claim, aside);
      unlinkSync(aside);
      fd = openSync(claim, "wx");
    } catch {
      return "checked-recently";
    }
  }
  try {
    closeSync(fd);
    const marker = readMarker(dataDir);
    if (checkedRecently(marker, now)) return "checked-recently";
    // The day is spent before anything runs: a failure, a hang or a crash is tried again tomorrow, never in a loop.
    return writeMarker(dataDir, { checkedAt: now, ...(marker.companionSeenIn ? { companionSeenIn: marker.companionSeenIn } : {}) }) ? "claimed" : "off";
  } finally {
    try {
      unlinkSync(claim);
    } catch {}
  }
}

/** The switches that keep it from running at all (env, config, the installers' opt-outs). */
function switchedOff(options: RunCompanionOptions): boolean {
  if (runCompanionOffByEnv(options.env ?? process.env)) return true;
  try {
    return !options.checksOn() || !!options.skipClaudePlugin?.();
  } catch {
    return true;
  }
}

/** One check (see the file's comment). Never throws; the outcome is for the log and the tests. */
export async function ensureRunCompanion(options: RunCompanionOptions): Promise<RunCompanionOutcome> {
  if (switchedOff(options)) return "off";
  const claimed = claimRunCompanionDay(options.dataDir, (options.now ?? Date.now)());
  if (claimed !== "claimed") return claimed;
  return runClaimedRunCompanion(options);
}

/** The check itself, the day already claimed (ensureRunCompanion; the CLI's detached child). Never throws. */
export async function runClaimedRunCompanion(options: RunCompanionOptions): Promise<RunCompanionOutcome> {
  if (switchedOff(options)) return "off";
  const before = readMarker(options.dataDir);
  const result = await attempt(options, before).catch((): Attempt => ({ outcome: "failed" }));
  const outcome = result.outcome;
  // This folder's entry: set by an install or a find, forgotten when the main plugin is gone there, else kept. The
  // marker is read again first: an installer may have written another folder's entry meanwhile.
  const latest = readMarker(options.dataDir);
  const seenIn = { ...latest.companionSeenIn };
  if (result.folder !== undefined) {
    if ((outcome === "installed" || outcome === "already-installed") && result.mainInstalledAt) seenIn[result.folder] = { seen: true, mainInstalledAt: result.mainInstalledAt };
    else if (outcome === "no-main-plugin") delete seenIn[result.folder];
  }
  writeMarker(options.dataDir, {
    checkedAt: latest.checkedAt ?? before.checkedAt ?? (options.now ?? Date.now)(),
    outcome,
    ...(Object.keys(seenIn).length ? { companionSeenIn: seenIn } : {}),
  });
  try {
    options.log?.(`plannotator-run: ${outcome}${result.reason ? `: ${result.reason}` : ""}`);
  } catch {}
  return outcome;
}

/**
 * `plannotator uninstall`: forget that the companion was ever seen (in every Claude Code config folder), so a later
 * install adds it again, and the day spent, so an install right after is picked up by the next session rather than
 * the next day. Silent.
 */
export function forgetRunCompanion(dataDir: string): void {
  const marker = readMarker(dataDir);
  if (!marker.companionSeenIn && marker.checkedAt === undefined) return;
  const { companionSeenIn: _forgotten, checkedAt: _spent, ...rest } = marker;
  writeMarker(dataDir, rest);
}

/**
 * An outcome, for a command that failed one sanitized line of why (failureReason), and once the plugin list was read
 * the config folder's key and the main plugin's `installedAt` (for this folder's entry in the marker).
 */
type Attempt = { outcome: RunCompanionOutcome; reason?: string; folder?: string; mainInstalledAt?: string };

/** The first line of `claude --version` that reads `x.y.z (Claude Code)` (a wrapper may print its own line first), or "". */
export function claudeCodeVersionLine(stdout: string): string {
  return stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => /^\d+\.\d+\.\d+ \(Claude Code\)/.test(l)) ?? "";
}

async function attempt(options: RunCompanionOptions, before: RunCompanionMarker): Promise<Attempt> {
  const e = await options.environment();
  const claude = e.which("claude");
  if (!claude) return { outcome: "no-claude" };
  // CLAUDECODE cleared, as the installers do: `cleanEnv` with the environment's own variables minus that one
  // (Windows names variables without regard to case).
  const isClaudeCode = (key: string) => (e.platform === "win32" ? key.toUpperCase() === "CLAUDECODE" : key === "CLAUDECODE");
  const runEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(e.env)) if (value !== undefined && !isClaudeCode(key)) runEnv[key] = value;
  // From the home folder: `plugin list` and the marketplace lookup never see a project's `.claude/settings*.json`.
  const run = (args: string[], timeoutMs: number) => e.run([claude, ...args], { timeoutMs, env: runEnv, cleanEnv: true, cwd: e.homeDir });

  const version = await run(["--version"], VERSION_TIMEOUT_MS);
  if (version.timedOut || version.exitCode !== 0 || !claudeTakesCompanion(claudeCodeVersionLine(version.stdout))) return { outcome: "old-or-unknown-claude" };

  const listed = await run(["plugin", "list", "--json"], LIST_TIMEOUT_MS);
  if (listed.timedOut || listed.exitCode !== 0) return { outcome: "failed", reason: failureReason(listed) };
  const plugins = readPluginList(listed.stdout);
  if (!plugins) return { outcome: "failed", reason: "plugin list: not a list" };
  const folder = runCompanionFolderKey(e);
  const mainInstalledAt = plugins.mainInstalledAt ?? undefined;
  const found = { folder, ...(mainInstalledAt ? { mainInstalledAt } : {}) };
  // Turned off by the person: nothing is added beside it.
  if (plugins.mainDisabled) return { outcome: "main-plugin-disabled", ...found };
  if (!plugins.main) return { outcome: "no-main-plugin", ...found };
  if (plugins.companion) return { outcome: "already-installed", ...found };
  // Seen installed in this config folder beside this same install of the main plugin, and gone now: the person
  // removed it, and it stays removed. Another folder, a main plugin installed again since, or an older marker: never
  // installed here.
  const seen = seenEntry(before, folder);
  if (seen && mainInstalledAt && seen.mainInstalledAt === mainInstalledAt) return { outcome: "left-removed", ...found };

  const install = () => run(["plugin", "install", CLAUDE_RUN_COMPANION_ID, "--scope", "user"], PLUGIN_TIMEOUT_MS);
  let installed = await install();
  if (!installed.timedOut && installed.exitCode !== 0 && unknownToMarketplace(`${installed.stdout}\n${installed.stderr}`)) {
    const updated = await run(["plugin", "marketplace", "update", "plannotator"], PLUGIN_TIMEOUT_MS);
    if (updated.timedOut || updated.exitCode !== 0) return { outcome: "failed", reason: failureReason(updated), ...found };
    installed = await install();
  }
  return !installed.timedOut && installed.exitCode === 0 ? { outcome: "installed", ...found } : { outcome: "failed", reason: failureReason(installed), ...found };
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

/** This CLI runs inside a Claude Code session: Claude Code marks what it starts, the mod tags its session. */
export function inClaudeCodeSession(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.CLAUDECODE === "1" || (env.PLANNOTATOR_SESSION_TAG ?? "").startsWith("claude-code:");
}

/** How to start this binary again: the compiled binary is its own entry; a source run passes its script. */
export interface SelfInvocation {
  binary: string;
  entry: string;
}

export interface RunCompanionFromCliOptions extends RunCompanionOptions {
  /** The CLI's version: a dev or source run (not a released x.y.z) never starts it. */
  version: string | undefined;
  invocation: SelfInvocation;
  /** Tests: stand in for the detached spawn. */
  start?: (argv: string[], spawnOptions: { cwd: string; env: Record<string, string | undefined> }) => void;
}

let startedFromCli = false;

/**
 * The CLI's part, once per process, on each session it registers: returns at once. Only in a Claude Code session,
 * only as a released build, only when the switches allow it and this process claims the day; then one detached
 * child of this binary runs the check (RUN_COMPANION_COMMAND) and outlives the CLI. True when that child started.
 */
export function startRunCompanionFromCli(options: RunCompanionFromCliOptions): boolean {
  if (startedFromCli) return false;
  startedFromCli = true;
  try {
    const env = options.env ?? process.env;
    if (!inClaudeCodeSession(env) || !options.version || !parseStableVersion(options.version)) return false;
    if (switchedOff(options)) return false;
    if (claimRunCompanionDay(options.dataDir, (options.now ?? Date.now)()) !== "claimed") return false;
    const argv = [options.invocation.binary, ...(options.invocation.entry ? [options.invocation.entry] : []), RUN_COMPANION_COMMAND];
    (options.start ?? startDetached)(argv, { cwd: homedir(), env: { ...env } });
    return true;
  } catch {
    return false;
  }
}

/** Its own process group (session), no stdio at all, unref'd: nothing reaches the hook's streams or holds it open. */
export function startDetached(argv: string[], spawnOptions: { cwd: string; env: Record<string, string | undefined> }): void {
  const child = spawn(argv[0]!, argv.slice(1), { cwd: spawnOptions.cwd, env: spawnOptions.env, detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}

/** Tests only: let the next CLI start run. */
export function resetRunCompanionFromCliForTest(): void {
  startedFromCli = false;
}
