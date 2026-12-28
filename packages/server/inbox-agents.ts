/**
 * Connecting the agents on this computer to the Plannotator Inbox (the
 * approved "inbox-agent-awareness" design, decisions 1, 2, 3, 7).
 *
 * `plannotator inbox` (never `--background`, never the shim or a connection
 * that starts a stopped Inbox) runs `connectInboxAgents` once per run: every
 * terminal agent found (its command on PATH, or its settings folder, the
 * install script's rules) gets a `plannotator-inbox` MCP server running
 * `<this CLI> inbox mcp`:
 *
 *  - through the agent's own `mcp add` command where it has one (Codex,
 *    Gemini CLI, Devin Desktop and Devin CLI, Amp, Cline, Pi without Plannotator's
 *    extension), so Plannotator never edits TOML or JSONC itself;
 *  - else as one key in a plain-JSON file, after a strict parse (Cursor,
 *    Kiro, the Claude desktop app);
 *  - Pi and OpenCode with Plannotator's extension or plugin: `inboxTool` on in
 *    config.json (the same write as the Settings switch);
 *  - Claude Code: nothing (its plugin's mod has the tool).
 *
 * `inbox/agents.json` records what was found or added. An agent with a record
 * is never added again by itself: an entry the person turned off in Settings,
 * or removed outside Plannotator, stays off. An entry named
 * `plannotator-inbox` that runs something else is never replaced.
 *
 * `plannotator uninstall` (plain and --purge) removes what this added
 * (`removeInboxAgentEntries`): recorded entries that still run Plannotator,
 * then a scan of the known files for one whose record is gone.
 *
 * Every process and file access goes through `AgentEnvironment`, so tests
 * point HOME, PATH and the agents' own variables at temp folders and fake
 * CLIs; the real agent CLIs are never run by a test.
 */

import { accessSync, closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { spawn as spawnChild } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { basename, isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { cutText } from "@plannotator/core/inbox-questions";
import { killWindowsProcessTree, planAgentJobSpawn } from "@plannotator/ai/providers/command-path";
import { envPathOf, foldEnvPath } from "./env-path";
import { launchCliArgv } from "./inbox-launch-windows-cli";
import {
  CLAUDE_CODE_MOD_MIN_VERSION,
  claudeCodeTooOldForMod,
  INBOX_AGENT_IDS,
  INBOX_AGENT_LABELS,
  INBOX_ANTIGRAVITY_DATA_DIRS,
  OMP_LOCAL_BUILD_REASON,
  inboxAgentList,
  inboxElsewhereText,
  inboxGrantText,
  inboxInstalledText,
  inboxInstallingText,
  type InboxAgentId,
  type InboxConnectReport,
  INBOX_MUSE_BIN,
  INBOX_MUSE_CONFIG_FOLDER,
  INBOX_MUSE_SETTINGS_FILE,
  INBOX_MUSE_SETTINGS_SEED,
  museMcpEntry,
  museMcpKey,
} from "@plannotator/core/inbox-types";
import {
  configuredInboxTool,
  inboxToolWith,
  loadConfig,
  parseInboxToolEnv,
  resolveClaudeCodeMod,
  resolveInboxMcpCommand,
  resolveInboxTool,
  resolvePiInboxTool,
  saveConfig,
  type InboxToolHost,
  type PlannotatorConfig,
} from "@plannotator/shared/config";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { qwenHome, qwenHomeIsRelative } from "@plannotator/shared/inbox/qwen-sessions";
import { INBOX_QWEN_TRUST_ON_CONNECT, QWEN_TRUST_REVOKED_REASON, ensureQwenTrust, retryQwenRevoke, setQwenTrust, type QwenTrustOutcome } from "./inbox-qwen-trust";
import { addJsonMember, removeJsonMember } from "./json-edit";
import { setAntigravityHooks } from "./inbox-antigravity-hooks";
import { HERMES_PLUGIN_INSTALL, HERMES_WAKE_GRANT, HERMES_WAKE_SETTING, HERMES_WAKE_UNDO_LINE } from "@plannotator/core/inbox-hermes";
import { hermesFound, hermesPluginInstalled, hermesWakeGranted } from "./inbox-hermes";
import { findCodexCli } from "@plannotator/shared/codex-cli";
import {
  agentFileContains,
  describeFsError,
  placeKey,
  readAgentFile,
  samePlace,
  stripJsonComments,
  withBom,
  writeAgentFileAtomic,
} from "./agent-files";

/** The server name every connect snippet uses (`packages/inbox/harnesses.ts`). */
export const INBOX_MCP_SERVER_NAME = "plannotator-inbox";
/** One agent's `mcp add` may take this long. */
export const INBOX_CONNECT_AGENT_TIMEOUT_MS = 10_000;
/** The whole step may take this long; agents still going are tried again at the next run. */
export const INBOX_CONNECT_TOTAL_TIMEOUT_MS = 30_000;
export const INBOX_AGENTS_FILE = "agents.json";
/** `PLANNOTATOR_INBOX_CONNECT=0` skips the step (dotfiles, managed setups). */
export const INBOX_CONNECT_ENV = "PLANNOTATOR_INBOX_CONNECT";

export interface AgentRunResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/**
 * The process boundary: home, environment, PATH lookup and running a CLI.
 * Tests give temp folders and fake CLIs; nothing here reads the real home
 * except `createAgentEnvironment()`.
 */
export interface AgentEnvironment {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The absolute path of `command` on the environment's PATH, or null; `codex`: else an app's own Codex CLI (packages/shared/codex-cli.ts). */
  which(command: string): string | null;
  /**
   * Run argv with no stdin, the environment's env, killed (with its process
   * group) after `timeoutMs`, when `signal` aborts, or when this process exits.
   * `cwd`: the folder it runs in (default: this process's). `env`: variables
   * set on top of the environment's for this run. `killGroup: false`: on the
   * limit or exit kill only the CLI itself, never its group (launch: a call
   * may be the one that starts the person's shared Claude supervisor).
   */
  /**
   * `cleanEnv`: the child gets `env` alone (PATH folded in), none of this process's. `stdin`: written to the child's
   * stdin, which is then closed (without it, stdin is ignored). `outputCap`: what is kept of each stream, in UTF-16 code units (default 64 Ki, about 64 KiB for ASCII).
   * `stdoutFile`: stdout goes to this file (made new, 0600; a pipe when it can't be made), read once the CLI exited
   * and then removed: a CLI that writes a long answer and exits at once can lose its end through a pipe, never a file.
   * `termFirstMs` (POSIX, with its group): on the limit or `signal`, SIGTERM first, and SIGKILL only if it is still
   * running this long after; the run answers once it ended. This process exiting still kills at once.
   */
  run(argv: readonly string[], options: { timeoutMs: number; signal?: AbortSignal; cwd?: string; env?: Readonly<Record<string, string>>; cleanEnv?: boolean; stdin?: string; outputCap?: number; killGroup?: boolean; stdoutFile?: string; termFirstMs?: number }): Promise<AgentRunResult>;
}

/** The real boundary: this process's home, environment and PATH. */
export function createAgentEnvironment(): AgentEnvironment {
  return createAgentEnvironmentFor({ platform: process.platform, homeDir: homedir(), env: process.env });
}

/** A boundary over a given home and environment: PATH lookups and runs use `env` (tests: fakes first on PATH). */
export function createAgentEnvironmentFor(input: {
  platform: NodeJS.Platform;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
}): AgentEnvironment {
  const { env, platform } = input;
  // Windows names PATH in any case (`Path`): the lookup reads it by any spelling.
  const onPath = (command: string) => Bun.which(command, { PATH: envPathOf(env, platform) ?? "" });
  const which = (command: string) => (command === "codex" ? findCodexCli(onPath(command), platform, input.homeDir) : onPath(command));
  return {
    platform,
    homeDir: input.homeDir,
    env,
    which,
    run: (argv, options) => {
      const runEnv = options.cleanEnv ? foldEnvPath({ ...options.env }, platform) : options.env ? foldEnvPath({ ...env, ...options.env }, platform) : env;
      const plan = windowsRunOf(argv, platform, which);
      if ("refused" in plan) return Promise.resolve({ exitCode: 127, timedOut: false, stdout: "", stderr: plan.refused });
      return spawnRun(plan.argv, runEnv, options.timeoutMs, options.signal, options.cwd, false, options.killGroup ?? true, plan.script, options.stdin, options.outputCap, options.stdoutFile, options.termFirstMs);
    },
  };
}

/**
 * A Windows `.cmd`/`.bat` CLI (npm's `claude.cmd`): the cmd.exe argv the agent jobs use (`planAgentJobSpawn`, #2372),
 * since a script can't be spawned without a shell. Null for an `.exe`, any other platform, or a program not found.
 * Arguments cmd.exe would misread are refused, never passed.
 */
export function windowsShimOf(
  argv: readonly string[],
  platform: NodeJS.Platform,
  which: (command: string) => string | null,
  exists?: (path: string) => boolean,
): { argv: string[] } | { refused: string } | null {
  if (platform !== "win32" || !argv[0]) return null;
  const find = (name: string) => (win32.isAbsolute(name) && (exists ?? existsSync)(name) ? name : which(name));
  const plan = planAgentJobSpawn([...argv], { which: find, platform, ...(exists ? { exists } : {}) });
  if (plan.unsafeScript) return { refused: plan.unsafeScript };
  return plan.verbatim ? { argv: plan.command } : null;
}

type WindowsScriptRun = "cmd" | "program" | null;

export function windowsRunOf(argv: readonly string[], platform: NodeJS.Platform, which: (command: string) => string | null): { argv: readonly string[]; script: WindowsScriptRun } | { refused: string } {
  const shim = windowsShimOf(argv, platform, which);
  if (!shim) return { argv, script: null };
  if ("argv" in shim) return { argv: shim.argv, script: "cmd" };
  const [name, ...args] = argv;
  const path = win32.isAbsolute(name!) && existsSync(name!) ? name! : which(name!);
  try {
    return path ? { argv: launchCliArgv([path, ...args], platform, which), script: "program" } : shim;
  } catch {
    return shim;
  }
}

/**
 * The agent CLIs running now, each as the function that kills its process
 * group. A run is in its own group (detached), so nothing else ends it: when
 * this process exits (a quit, a restart, the end of a test run) before a
 * run's own time limit, the exit handler kills what is left, or a hung CLI
 * would run on with no parent, forever.
 */
const liveRuns = new Set<() => void>();
let exitHandlerInstalled = false;
function killLiveRuns(): void {
  for (const kill of [...liveRuns]) kill();
}

/** How many agent CLIs this process is running now (tests). */
export function liveAgentRunCount(): number {
  return liveRuns.size;
}

/**
 * Run argv in its own process group (POSIX), no stdin. The answer comes when
 * the process exits, never when its output closes, so a grandchild that keeps
 * stdout open cannot hold it. On the time limit, when `signal` aborts, or when
 * this process exits first, the whole group is killed (SIGKILL), so a CLI that
 * hangs never outlives its run. A CLI that exited by itself is left alone (its
 * group may hold a daemon it started on purpose). `killGroup: false` kills
 * only the CLI itself, so a daemon it is starting survives even a time-out.
 */
export function runWithTimeout(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs: number,
  signal?: AbortSignal,
  cwd?: string,
  killGroup = true,
): Promise<AgentRunResult> {
  return spawnRun(argv, env, timeoutMs, signal, cwd, false, killGroup);
}

/**
 * For a CLI that must not be stopped partway, because it may be holding
 * something only it can save (Claude Code renewing a login it just spent).
 * This process ending, however it ends, leaves the run to finish by itself.
 * While this process lives, the group is killed only at `hardLimitMs`, a last
 * resort for one that is truly stuck. Its stderr is not piped: a pipe with
 * nobody left reading could fail a write in the middle of its work.
 */
export function runUntilExit(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  hardLimitMs: number,
  /** `cwd`: the folder it runs in (default: this process's). `platform` with `which`: a Windows `.cmd` CLI runs through cmd.exe (`windowsShimOf`), as `AgentEnvironment.run` does. */
  /** `stdin`: written, then closed. `outputCap`: the most of stdout kept (default 64 KiB). `keepStderr`: answered too, through a file (made new, 0600, removed after). */
  options: { cwd?: string; platform?: NodeJS.Platform; which?: (command: string) => string | null; stdin?: string; outputCap?: number; keepStderr?: boolean } = {},
): Promise<AgentRunResult> {
  const plan = options.platform && options.which ? windowsRunOf(argv, options.platform, options.which) : { argv, script: null };
  if ("refused" in plan) return Promise.resolve({ exitCode: 127, timedOut: false, stdout: "", stderr: plan.refused });
  return spawnRun(plan.argv, env, hardLimitMs, undefined, options.cwd, true, true, plan.script, options.stdin, options.outputCap, undefined, undefined, options.keepStderr ? join(tmpdir(), `plannotator-run-${randomUUID()}.err`) : undefined);
}

/**
 * `runUntilExit` with no limit at all: never killed, however long it takes,
 * and left to finish if this process stops. For a run that writes a login
 * (`claude auth logout`), where a kill at any moment could land mid-write.
 */
export function runToExit(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<AgentRunResult> {
  return spawnRun(argv, env, Number.POSITIVE_INFINITY, undefined, undefined, true);
}

function spawnRun(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  cwd: string | undefined,
  outlivesThisProcess: boolean,
  killGroup = true,
  windowsScript: WindowsScriptRun = null,
  stdin?: string,
  outputCap = 64 * 1024,
  stdoutFile?: string,
  /** POSIX group runs: a stop sends SIGTERM, then SIGKILL after this long if it still runs (`AgentEnvironment.run`). */
  termFirstMs?: number,
  stderrFile?: string,
): Promise<AgentRunResult> {
  return new Promise((resolveRun) => {
    if (signal?.aborted) {
      resolveRun({ exitCode: 124, timedOut: true, stdout: "", stderr: "" });
      return;
    }
    // stdout into a file of its own (`stdoutFile`), when it can be made: read once the CLI exited, then removed.
    let outFd: number | null = null;
    if (stdoutFile !== undefined) {
      try {
        outFd = openSync(stdoutFile, "wx", 0o600);
      } catch {
        outFd = null;
      }
    }
    const outFile = outFd === null ? null : stdoutFile!;
    let errFd: number | null = null;
    if (stderrFile !== undefined) {
      try {
        errFd = openSync(stderrFile, "wx", 0o600);
      } catch {
        errFd = null;
      }
    }
    const errFile = errFd === null ? null : stderrFile!;
    const done = (answer: AgentRunResult) => {
      let result = answer;
      if (errFile !== null) {
        if (!answer.timedOut) result = { ...answer, stderr: answer.stderr || readRunOutputFile(errFile, outputCap) };
        try {
          unlinkSync(errFile);
        } catch {
          // Already gone.
        }
      }
      if (outFile === null) return resolveRun(result);
      const text = result.timedOut ? "" : readRunOutputFile(outFile, outputCap);
      try {
        unlinkSync(outFile);
      } catch {
        // Already gone.
      }
      resolveRun({ ...result, stdout: text });
    };
    let child: ReturnType<typeof spawnChild>;
    try {
      child = spawnChild(argv[0]!, argv.slice(1), {
        stdio: [stdin === undefined ? "ignore" : "pipe", outFd ?? "pipe", errFd ?? (outlivesThisProcess ? "ignore" : "pipe")],
        env: { ...env } as NodeJS.ProcessEnv,
        ...(cwd ? { cwd } : {}),
        detached: process.platform !== "win32",
        windowsHide: true,
        ...(windowsScript === "cmd" ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      if (outFd !== null) closeSync(outFd);
      if (errFd !== null) closeSync(errFd);
      done({ exitCode: 127, timedOut: false, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
      return;
    }
    // The child has its own copy of the file: this one is never written through.
    if (outFd !== null) closeSync(outFd);
    if (errFd !== null) closeSync(errFd);
    if (stdin !== undefined && child.stdin) {
      // A child that exits without reading it closes the pipe: that is its answer, not this process's error.
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let exited = false;
    // `outputCap` counts UTF-16 code units (string length), not bytes. Each stream is decoded across chunks, so a
    // character split between two chunks (likely in a long output) is kept whole, never U+FFFD.
    const cap = (text: string) => (text.length > outputCap ? text.slice(0, outputCap) : text);
    const outText = new StringDecoder("utf8");
    const errText = new StringDecoder("utf8");
    child.stdout?.on("data", (chunk: Buffer) => (stdout = cap(stdout + outText.write(chunk))));
    child.stderr?.on("data", (chunk: Buffer) => (stderr = cap(stderr + errText.write(chunk))));
    child.stdout?.on("end", () => (stdout = cap(stdout + outText.end())));
    child.stderr?.on("end", () => (stderr = cap(stderr + errText.end())));
    const kill = () => {
      liveRuns.delete(kill);
      // Once it exited, its pid (and group id) may name another process.
      if (exited) return;
      try {
        if (killGroup && process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else if (!(windowsScript && killGroup && killWindowsProcessTree(child.pid))) child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
    };
    const stopped: AgentRunResult = { exitCode: 124, timedOut: true, stdout: "", stderr: "" };
    /** `termFirstMs`: SIGTERM sent to the group; this timer kills what is left. */
    let ending: ReturnType<typeof setTimeout> | undefined;
    const stopRun = () => {
      if (settled || ending !== undefined) return;
      if (termFirstMs !== undefined && killGroup && process.platform !== "win32" && child.pid && !exited) {
        try {
          process.kill(-child.pid, "SIGTERM");
          ending = setTimeout(() => {
            kill();
            finish(stopped);
          }, termFirstMs);
          return;
        } catch {
          // Its group is gone: killed as without `termFirstMs`.
        }
      }
      kill();
      finish(stopped);
    };
    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(ending);
      signal?.removeEventListener("abort", stopRun);
      liveRuns.delete(kill);
      child.stdout?.destroy();
      child.stderr?.destroy();
      done(result);
    };
    // No limit (`runToExit`): no timer, since setTimeout would take Infinity as 1 ms.
    const timer = Number.isFinite(timeoutMs) ? setTimeout(stopRun, timeoutMs) : undefined;
    if (outlivesThisProcess) {
      // Not in liveRuns, and nothing here keeps this process up for it.
      timer?.unref?.();
      child.unref();
      (child.stdout as { unref?: () => void } | null)?.unref?.();
    } else {
      liveRuns.add(kill);
      if (!exitHandlerInstalled) {
        exitHandlerInstalled = true;
        process.on("exit", killLiveRuns);
      }
    }
    signal?.addEventListener("abort", stopRun, { once: true });
    child.on("error", (error) => {
      exited = true;
      finish({ exitCode: 127, timedOut: false, stdout, stderr: error.message });
    });
    // A short grace after exit for the last of its own output, then answer whatever a grandchild holds.
    child.on("exit", (code, exitSignal) => {
      exited = true;
      liveRuns.delete(kill);
      if (ending !== undefined) {
        // It ended on the SIGTERM: what else of its group ignored it is killed now (a group id names no other
        // process while one of its members lives; with none left, the kill finds nothing).
        clearTimeout(ending);
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          // Nothing left.
        }
        setTimeout(() => finish(stopped), 50);
        return;
      }
      setTimeout(() => finish({ exitCode: code ?? (exitSignal ? 128 : 1), timedOut: false, stdout, stderr }), 50);
    });
  });
}

/**
 * A run's stdout file, as text: `outputCap` UTF-16 code units at most, read from at most 3 bytes for each (UTF-8 never
 * takes more for one), so a huge file is never read whole. "" when it can't be read.
 */
function readRunOutputFile(file: string, outputCap: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(Math.min(fstatSync(fd).size, outputCap * 3));
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, size);
      if (n <= 0) break;
      size += n;
    }
    const text = buffer.subarray(0, size).toString("utf8");
    return text.length > outputCap ? text.slice(0, outputCap) : text;
  } catch {
    return "";
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * A test run (the preload marks it with PLANNOTATOR_TEST_SANDBOX) may touch
 * agents only in a scratch home: a test that forgot to point HOME at a temp
 * folder must never reach the person's real ~/.codex or ~/.cursor.
 */
export function agentHomeAllowed(e: Pick<AgentEnvironment, "homeDir" | "env">): boolean {
  if (!e.env.PLANNOTATOR_TEST_SANDBOX && !process.env.PLANNOTATOR_TEST_SANDBOX) return true;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const home = real(e.homeDir);
  return [tmpdir(), "/tmp", "/private/tmp"].some((root) => {
    const base = real(root).replace(/[\\/]+$/, "");
    return home.startsWith(`${base}${sep}`) || home.startsWith(`${base}/`);
  });
}

/** `PLANNOTATOR_INBOX_CONNECT`: `0`/`false`/`off`/`disabled` skip the step. */
export function inboxConnectDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[INBOX_CONNECT_ENV]?.trim().toLowerCase();
  return value === "0" || value === "false" || value === "off" || value === "disabled";
}

// ---------------------------------------------------------------------------
// Paths

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return path;
}

function envDir(e: AgentEnvironment, name: string): string | null {
  const value = e.env[name]?.trim();
  if (!value) return null;
  const path = expandHome(value, e.homeDir);
  return isAbsolute(path) ? path : null;
}

/** `$CODEX_HOME` (a relative one resolved against the working folder, as Codex does), else `~/.codex`. */
export function codexHome(e: AgentEnvironment): string {
  const value = e.env.CODEX_HOME?.trim();
  if (value) return resolve(expandHome(value, e.homeDir));
  return join(e.homeDir, ".codex");
}
export function claudeConfigDir(e: AgentEnvironment): string {
  return envDir(e, "CLAUDE_CONFIG_DIR") ?? join(e.homeDir, ".claude");
}
/**
 * Claude Code's global config, the file it picks itself (2.1.316): `$CLAUDE_CONFIG_DIR/.claude.json` when that is set,
 * else `~/.claude.json` (`.claude-custom-oauth.json` with `CLAUDE_CODE_CUSTOM_OAUTH_URL` set). A legacy `.config.json`
 * in its config folder wins when it has anything in it, or is empty and writable with the usual file absent.
 */
export function claudeGlobalConfigPath(e: AgentEnvironment): string {
  const usual = join(envDir(e, "CLAUDE_CONFIG_DIR") ?? e.homeDir, e.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? ".claude-custom-oauth.json" : ".claude.json");
  const legacy = join(claudeConfigDir(e), ".config.json");
  try {
    const stat = statSync(legacy);
    if (stat.isFile() && (stat.size > 0 || ((stat.mode & 0o222) !== 0 && !existsSync(usual)))) return legacy;
  } catch {
    // No legacy file: the usual one.
  }
  return usual;
}

/** The most `.claude.json` a read-only lookup reads (it holds per-project history and often passes 1 MiB). */
export const CLAUDE_JSON_MAX_BYTES = 32 * 1024 * 1024;
export function piAgentDir(e: AgentEnvironment): string {
  return envDir(e, "PI_CODING_AGENT_DIR") ?? join(e.homeDir, ".pi", "agent");
}
export function xdgConfigHome(e: AgentEnvironment): string {
  return envDir(e, "XDG_CONFIG_HOME") ?? join(e.homeDir, ".config");
}
export function museDir(e: AgentEnvironment): string {
  return join(xdgConfigHome(e), INBOX_MUSE_CONFIG_FOLDER);
}
function museSettings(e: AgentEnvironment): string {
  return join(museDir(e), INBOX_MUSE_SETTINGS_FILE);
}
function museKeys(path: string | null): string[] {
  const read = path ? readAgentFile(path) : null;
  if (read?.kind !== "file") return [museMcpKey(null)];
  try {
    return [museMcpKey(JSON.parse(read.text))];
  } catch {
    return [museMcpKey(null)];
  }
}
export function openCodeConfigDir(e: AgentEnvironment): string {
  return envDir(e, "OPENCODE_CONFIG_DIR") ?? join(xdgConfigHome(e), "opencode");
}
const ANTIGRAVITY_DATA_FOLDERS = Object.values(INBOX_ANTIGRAVITY_DATA_DIRS);
/** Antigravity's MCP file, read by the CLI, the App and the IDE alike. */
export function antigravityMcpConfig(e: AgentEnvironment): string {
  return join(e.homeDir, ".gemini", "config", "mcp_config.json");
}
/** Gemini CLI's folder: `.gemini` under `$GEMINI_CLI_HOME` when set, else under the home folder. */
export function geminiDir(e: AgentEnvironment): string {
  return join(envDir(e, "GEMINI_CLI_HOME") ?? e.homeDir, ".gemini");
}
/**
 * Qwen Code's folder: `QWEN_HOME` itself when set (in the environment, else
 * in `~/.qwen/.env` or `~/.env`, as Qwen reads it), else `~/.qwen`. A relative
 * `QWEN_HOME` depends on the folder Qwen runs in; it is resolved against the
 * home folder, where Plannotator runs `qwen` (and the connect leaves it to the
 * person).
 */
export function qwenDir(e: AgentEnvironment): string {
  return qwenHome(e.env, e.homeDir, e.homeDir);
}
/**
 * Devin's settings folder, read by the Devin CLI and by Devin Desktop's Devin Local agent alike:
 * `$XDG_CONFIG_HOME/devin` (macOS too), `%APPDATA%\devin` on Windows, where XDG is not read.
 */
export function devinDir(e: AgentEnvironment): string {
  if (e.platform === "win32") return join(envDir(e, "APPDATA") ?? join(e.homeDir, "AppData", "Roaming"), "devin");
  return join(xdgConfigHome(e), "devin");
}

/**
 * Devin's `plannotator-inbox`: in `mcp_config.json` from Devin CLI 3000.3 (which moves any entry left in
 * `config.json` there when it starts), in `config.json`'s `mcpServers` before it. The file that holds it, else
 * `mcp_config.json`.
 */
function devinEntry(e: AgentEnvironment, read?: RawReadOptions): { file: string; raw: RawEntry } {
  const file = join(devinDir(e), "mcp_config.json");
  const raw = rawJsonEntry(file, ["mcpServers"], true, read);
  if (raw.kind !== "absent") return { file, raw };
  const legacy = join(devinDir(e), "config.json");
  const old = rawJsonEntry(legacy, ["mcpServers"], true, read);
  return old.kind === "value" ? { file: legacy, raw: old } : { file, raw };
}

/** The Claude desktop app's settings folder on this platform. */
export function claudeAppDir(e: AgentEnvironment): string {
  if (e.platform === "darwin") return join(e.homeDir, "Library", "Application Support", "Claude");
  if (e.platform === "win32") return join(envDir(e, "APPDATA") ?? join(e.homeDir, "AppData", "Roaming"), "Claude");
  return join(xdgConfigHome(e), "Claude");
}

/** `~/.codex/config.toml` for display: the home folder as `~`. */
export function displayPath(path: string | null, e: Pick<AgentEnvironment, "homeDir">): string | null {
  if (!path) return null;
  const home = e.homeDir.replace(/[\\/]+$/, "");
  if (path === home) return "~";
  if (path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)) return `~${path.slice(home.length)}`;
  return path;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The install script's Codex rule: `$CODEX_HOME` holds something besides skills/. */
function codexHomeHasUserConfig(e: AgentEnvironment): boolean {
  const dir = codexHome(e);
  if (!isDir(dir)) return false;
  try {
    return readdirSync(dir).some((name) => name !== "skills" && name !== ".DS_Store");
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Reading an entry

/** What a config holds under `plannotator-inbox`. */
export type InboxEntryRead =
  | { kind: "absent" }
  /** It runs this Inbox's stdio entry (or a recorded / Plannotator one; see `ownsEntry`). */
  | { kind: "ours"; argv: string[] }
  | { kind: "other"; argv: string[] | null }
  /** The file could not be read or parsed; nothing is written to it. `tooBig`: only its size stopped the read. */
  | { kind: "unreadable"; reason: string; tooBig?: true };

/**
 * Whether argv runs a Plannotator Inbox stdio entry, for uninstall's scan of
 * files whose record is gone and for "already connected": ends in `inbox
 * mcp`, and the program is a binary named exactly `plannotator` (any
 * folder), or a source checkout's entry script (`…/apps/hook/server/index.ts`
 * run by bun or node). `my-plannotator-proxy` is not.
 */
export function isPlannotatorInboxCommand(argv: readonly string[]): boolean {
  if (argv.length < 3) return false;
  if (argv[argv.length - 2] !== "inbox" || argv[argv.length - 1] !== "mcp") return false;
  const program = argv.slice(0, -2);
  if (program.length === 1) return /^plannotator(?:\.exe)?$/i.test(basename(program[0]!.replace(/\\/g, "/")));
  if (program.length === 2) {
    return /^(?:bun|node)(?:\.exe)?$/i.test(basename(program[0]!.replace(/\\/g, "/"))) && /[\\/]apps[\\/]hook[\\/]server[\\/]index\.ts$/.test(program[1]!);
  }
  return false;
}

/** A server entry's argv: `{ command, args }`, OpenCode's `command: [...]`, or an HTTP entry. */
export function entryArgv(value: unknown): string[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.command) && record.command.every((w) => typeof w === "string")) return record.command as string[];
  if (typeof record.command === "string") {
    const args = Array.isArray(record.args) ? record.args.filter((w): w is string => typeof w === "string") : [];
    return [record.command, ...args];
  }
  return null;
}

const sameArgv = (a: readonly string[] | null, b: readonly string[] | null) => !!a && !!b && a.length === b.length && a.every((w, i) => w === b[i]);

/**
 * Whether an entry is ours: exactly the command this CLI writes (or the one a
 * record says it wrote), else, with `heuristic`, any Plannotator Inbox entry
 * (`isPlannotatorInboxCommand`).
 */
export function ownsEntry(argv: readonly string[] | null, ours: readonly (readonly string[])[], heuristic: boolean): boolean {
  if (!argv) return false;
  if (ours.some((command) => sameArgv(argv, command))) return true;
  return heuristic && isPlannotatorInboxCommand(argv);
}

/** The value at a key path (a key may hold dots, as Amp's `amp.mcpServers`). */
function at(root: unknown, keys: readonly string[]): unknown {
  let value = root;
  for (const key of keys) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** The raw `plannotator-inbox` value in a file: absent, a value, or why it cannot be read. */
type RawEntry = { kind: "absent" } | { kind: "value"; value: unknown } | { kind: "unreadable"; reason: string; tooBig?: true };

/**
 * How a read-only look reads (uninstall's scan, uninstall-inbox-references.ts);
 * the Inbox's own reads pass nothing.
 */
export type RawReadOptions = {
  /** The most it reads and parses (readAgentFile's 1 MiB by default). */
  maxBytes?: number;
  /** Comments and trailing commas allowed in any agent's JSON, not only the JSONC ones. */
  lenient?: boolean;
  /** A file over this size is first searched, raw, for "plannotator-inbox": without it, it is not decoded at all. */
  searchAbove?: number;
};

/** A raw search said the entry's name is not in the file, or the file could not be searched. */
function searchedFirst(path: string, read: RawReadOptions | undefined): RawEntry | null {
  if (read?.searchAbove === undefined) return null;
  const found = agentFileContains(path, INBOX_MCP_SERVER_NAME, read.searchAbove);
  if (found === "absent") return { kind: "absent" };
  if (typeof found === "object") return { kind: "unreadable", reason: found.refused };
  return null;
}

/** Strict JSON; when `lenient`, then with comments and trailing commas too. */
function parseJsonLeniently(text: string, lenient: boolean): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!lenient) throw error;
    return JSON.parse(stripJsonComments(text));
  }
}

function rawJsonEntry(path: string, keys: readonly string[], jsonc: boolean, options?: RawReadOptions): RawEntry {
  const searched = searchedFirst(path, options);
  if (searched) return searched;
  const read = readAgentFile(path, options?.maxBytes);
  if (read.kind === "missing") return { kind: "absent" };
  if (read.kind === "refused") return read.tooBig ? { kind: "unreadable", reason: read.reason, tooBig: true } : { kind: "unreadable", reason: read.reason };
  if (!read.text.trim()) return { kind: "absent" };
  let parsed: unknown;
  try {
    parsed = jsonc ? JSON.parse(stripJsonComments(read.text)) : parseJsonLeniently(read.text, options?.lenient === true);
  } catch {
    return { kind: "unreadable", reason: "it is not plain JSON" };
  }
  const value = at(parsed, [...keys, INBOX_MCP_SERVER_NAME]);
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
}

/** Codex's config.toml, parsed as TOML (every form: tables, inline tables, dotted keys, quoted parts). */
function rawCodexEntry(path: string, options?: RawReadOptions): RawEntry {
  const searched = searchedFirst(path, options);
  if (searched) return searched;
  const read = readAgentFile(path, options?.maxBytes);
  if (read.kind === "missing") return { kind: "absent" };
  if (read.kind === "refused") return read.tooBig ? { kind: "unreadable", reason: read.reason, tooBig: true } : { kind: "unreadable", reason: read.reason };
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(read.text);
  } catch {
    return { kind: "unreadable", reason: "it is not valid TOML" };
  }
  const value = at(parsed, ["mcp_servers", INBOX_MCP_SERVER_NAME]);
  return value === undefined ? { kind: "absent" } : { kind: "value", value };
}

function classify(raw: RawEntry, ours: readonly (readonly string[])[], heuristic: boolean): InboxEntryRead {
  if (raw.kind !== "value") return raw;
  const argv = entryArgv(raw.value);
  return ownsEntry(argv, ours, heuristic) ? { kind: "ours", argv: argv! } : { kind: "other", argv };
}

/** Codex's `plannotator-inbox` in config.toml (read only; `codex mcp` writes it). `ours`: the commands that count as ours. */
export function readCodexEntry(path: string, ours: readonly (readonly string[])[] = [], heuristic = true): InboxEntryRead {
  return classify(rawCodexEntry(path), ours, heuristic);
}

// ---------------------------------------------------------------------------
// The agents

/** How a found agent is connected. */
type ConnectWay =
  /** Run the agent's own `mcp add`; remove with its `mcp remove`. */
  | { kind: "cli"; bin: string; add: (command: readonly string[]) => string[]; remove: string[] }
  /** One key in a JSON file (`json`: how it is edited). */
  | { kind: "json"; keys: readonly string[]; json?: JsonFileRules; entry?: (command: readonly string[]) => Record<string, unknown> }
  /**
   * `inboxTool` on for Plannotator's own extension/plugin; `then`: the agent's own command that finishes connecting it.
   * `piHost: "oh-my-pi"`: Plannotator's Pi extension inside Oh My Pi, whose tool is on with nothing configured
   * (resolvePiInboxTool), so connecting it writes no `inboxTool` key (that key is Pi's too).
   */
  | { kind: "tool"; host: InboxToolHost; then?: ToolConnectStep; piHost?: "oh-my-pi" }
  /** Only a person can connect it; `why` says how. */
  | { kind: "manual"; why: string }
  /** Nothing to do (Claude Code). */
  | { kind: "none" };

interface AgentSpec {
  id: InboxAgentId;
  /** Found on this computer. */
  detect(e: AgentEnvironment): boolean;
  /**
   * How it is connected, once found. `probe`: ask the CLI its `--version`
   * first (before writing anything); without it (the Settings model, a read)
   * nothing is run.
   */
  way(e: AgentEnvironment, probe?: boolean): Promise<ConnectWay>;
  /** Where its `plannotator-inbox` entry lives (null: unknown, or not a file). */
  file(e: AgentEnvironment): string | null;
  /** The raw entry, read only. Null: the agent's file is not known; the record decides. */
  raw(e: AgentEnvironment, read?: RawReadOptions): RawEntry | null;
  /** How uninstall removes it, when not a JSON key. */
  remove?: { bin: string; args: string[] };
}

/**
 * How Plannotator edits an agent's JSON file itself. `comments`: the file is
 * JSON with comments (json-edit.ts keeps every one). `keepReadOnly`: a
 * read-only file is left as it is (the person locked it), never replaced.
 */
export interface JsonFileRules {
  comments?: boolean;
  keepReadOnly?: boolean;
  seed?: Readonly<Record<string, unknown>>;
}

const NAME = INBOX_MCP_SERVER_NAME;

/** Whether Plannotator's Pi extension is installed (Pi's settings.json `packages`). */
export function piExtensionInstalled(e: AgentEnvironment): boolean {
  const read = readAgentFile(join(piAgentDir(e), "settings.json"));
  if (read.kind !== "file") return false;
  try {
    const packages = (JSON.parse(stripJsonComments(read.text)) as { packages?: unknown }).packages;
    if (!Array.isArray(packages)) return false;
    return packages.some((entry) => {
      const source = typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as { source?: unknown }).source : null;
      return typeof source === "string" && /@plannotator[\\/]+pi-extension|plannotator[\\/]+apps[\\/]+pi-extension/.test(source);
    });
  } catch {
    return false;
  }
}

/** The npm package Oh My Pi installs as Plannotator's extension (`omp plugin install`). */
export const OMP_EXTENSION_PACKAGE = "@plannotator/pi-extension";
/**
 * What an extension says in its package.json (`plannotator.features`) when its `plannotator_inbox` tool is on in Oh
 * My Pi with nothing configured. Read from the installed package, never inferred from a version number, so a
 * release that carries the change is current whatever its number (apps/pi-extension/package.json carries it).
 */
export const OMP_EXTENSION_FEATURE = "omp-inbox-tool-default";

/**
 * Oh My Pi's plugin folders. First the one OMP installs into: `$XDG_DATA_HOME/omp/plugins` once `$XDG_DATA_HOME/omp`
 * exists, on Linux and macOS only, else `~/.omp/plugins`; then, with XDG, `~/.omp/plugins` too, where OMP keeps its
 * plugins instead when another agent dir (`PI_CODING_AGENT_DIR`) or a profile is in use (can1357/oh-my-pi
 * packages/utils/src/dirs.ts, DirResolver and its `isDefault`). The installers read the same folders.
 */
export function ompPluginDirs(e: AgentEnvironment): string[] {
  const xdg = e.platform === "linux" || e.platform === "darwin" ? envDir(e, "XDG_DATA_HOME") : null;
  const home = join(e.homeDir, ".omp", "plugins");
  return xdg && isDir(join(xdg, "omp")) ? [join(xdg, "omp", "plugins"), home] : [home];
}

/**
 * Plannotator's extension as Oh My Pi installed it, read only. Null: OMP's plugin manifest (`<plugins>/package.json`
 * dependencies) does not list it. `version` "": listed, but the package's own package.json can't be read (an install
 * cut short: treated as not installed, so it is installed again). `pinned`: the manifest holds an exact version
 * (`omp plugin install @plannotator/pi-extension@0.28.60`), left as it is. `local`: a local build, never installed or
 * upgraded over, whatever its package says: `<plugins>/node_modules/@plannotator/pi-extension` is a symlink (a junction
 * on Windows), which is all `omp plugin link <path>` and `omp plugin install <path>` write besides a lock entry, with
 * nothing in the manifest (oh-my-pi plugins/manager.ts `link`, directory-link.ts); or the manifest holds a spec that is
 * not an npm range or tag (a git URL). `spec` is then the link's target. `current`: its Inbox tool is on in OMP.
 * A pin or a local build counts in any of `ompPluginDirs`; any other install only in the first, the one OMP installs into.
 */
export interface OmpExtension {
  version: string;
  spec: string;
  pinned: boolean;
  local: boolean;
  current: boolean;
  dir: string;
}

export function ompExtension(e: AgentEnvironment): OmpExtension | null {
  const found = ompPluginDirs(e).map(ompExtensionIn);
  return found.find((ext) => ext?.pinned || ext?.local) ?? found[0] ?? null;
}

/** Plannotator's extension in one OMP plugin folder (`ompExtension`). */
function ompExtensionIn(dir: string): OmpExtension | null {
  const entry = join(dir, "node_modules", ...OMP_EXTENSION_PACKAGE.split("/"));
  const link = symlinkTarget(entry);
  if (link !== null) return { ...ompPackageState(entry), spec: link, pinned: false, local: true, dir };
  const manifest = readAgentFile(join(dir, "package.json"));
  if (manifest.kind !== "file") return null;
  let spec: unknown;
  try {
    const deps = (JSON.parse(manifest.text) as { dependencies?: unknown }).dependencies;
    if (!deps || typeof deps !== "object" || !(OMP_EXTENSION_PACKAGE in deps)) return null;
    spec = (deps as Record<string, unknown>)[OMP_EXTENSION_PACKAGE];
  } catch {
    return null;
  }
  const text = typeof spec === "string" ? spec.trim() : "";
  const pinned = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(text);
  const local = ompSpecIsLocal(text);
  return { ...ompPackageState(entry), spec: text, pinned, local, dir };
}

/** The target of a symlink or junction at `path`, null when `path` is not one. */
function symlinkTarget(path: string): string | null {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null;
    return readlinkSync(path);
  } catch {
    return null;
  }
}

/** The installed package's version ("" when unreadable) and whether its Inbox tool is on in OMP. */
function ompPackageState(entry: string): { version: string; current: boolean } {
  const pkg = readAgentFile(join(entry, "package.json"));
  if (pkg.kind !== "file") return { version: "", current: false };
  try {
    const parsed = JSON.parse(pkg.text) as { version?: unknown; plannotator?: { features?: unknown } };
    const version = typeof parsed.version === "string" ? parsed.version : "";
    const features = parsed.plannotator?.features;
    return { version, current: version !== "" && Array.isArray(features) && features.includes(OMP_EXTENSION_FEATURE) };
  } catch {
    return { version: "", current: false };
  }
}

/**
 * Whether a manifest spec names a local build: anything that is not an npm range, version or dist-tag. Those never
 * hold ":", "/" or "\\" and never start with "." (`link:../x`, `file:/x`, `./x`, `git+https://…`, `github:o/r`,
 * `o/r`, `workspace:*`, an `npm:` alias), so one that does is the person's own.
 */
export function ompSpecIsLocal(spec: string): boolean {
  return /[:/\\]/.test(spec) || spec.startsWith(".");
}

/** The extension's version as OMP installed it: null when not listed, "" when its package can't be read. */
export function ompExtensionVersion(e: AgentEnvironment): string | null {
  return ompExtension(e)?.version ?? null;
}

/** Whether Oh My Pi has an extension whose Inbox tool is on by default (installed, readable, with the feature). */
export function ompExtensionCurrent(e: AgentEnvironment): boolean {
  return ompExtension(e)?.current === true;
}

/**
 * How long `omp plugin install` may take at the Inbox (it downloads the package). Run outside the connect step's
 * total limit, off the request path (`startAgentInstall`).
 */
export const OMP_INSTALL_TIMEOUT_MS = 180_000;

/** Why an OMP install or upgrade ran and the extension is still not current: what is actually there. */
function ompNotDone(line: string, e: AgentEnvironment): string {
  const ext = ompExtension(e);
  if (!ext) return `${line} ran, but Oh My Pi's plugin folder does not list the extension`;
  if (ext.version === "") return `${line} ran, but the extension's package in Oh My Pi's plugin folder can't be read`;
  return `${line} ran, but Oh My Pi still has an older Plannotator extension (${ext.version})`;
}

/**
 * Oh My Pi's way: Plannotator's Pi extension and its tool. The connect step installs the extension with OMP's own
 * command when it is not there (or its package can't be read), or moves one without the OMP default
 * (`omp plugin upgrade`). An exact version the person pinned in OMP, and a local build, are left as they are.
 */
function ompWay(e: AgentEnvironment): ConnectWay {
  const ext = ompExtension(e);
  // A pin is the person's whether or not its package can be read, as the installers read it.
  const args = ext?.local || ext?.pinned ? null : !ext || ext.version === "" ? ["plugin", "install", OMP_EXTENSION_PACKAGE] : !ext.current && !ext.pinned ? ["plugin", "upgrade", OMP_EXTENSION_PACKAGE] : null;
  const step: ToolConnectStep | null = args
    ? { bin: "omp", args, done: ompExtensionCurrent, cwd: e.homeDir, timeoutMs: OMP_INSTALL_TIMEOUT_MS, seen: (env) => ompExtensionVersion(env), notDone: ompNotDone }
    : null;
  return { kind: "tool", host: "pi", piHost: "oh-my-pi", ...(step ? { then: step } : {}) };
}

/**
 * An extension Oh My Pi keeps as the person set it: a local build (said whatever its state), or a pin too old to have
 * its Inbox tool on there, or one whose package can't be read (still the person's pin: never installed over).
 * `on`: its tool is on in OMP by default. Null: neither.
 */
function ompKept(e: AgentEnvironment): { reason: string; on: boolean } | null {
  const ext = ompExtension(e);
  if (ext?.local) return { reason: OMP_LOCAL_BUILD_REASON, on: ext.current };
  if (!ext || !ext.pinned || ext.current) return null;
  return { reason: `Plannotator's extension is pinned to ${ext.version || ext.spec.replace(/^v/, "")} in Oh My Pi, a version with its Inbox tool off there by default. omp plugin install ${OMP_EXTENSION_PACKAGE} moves it to the newest.`, on: false };
}

/** Whether a tool way's Inbox tool is on: Oh My Pi's own default, else the host's. */
function toolWayOn(way: Extract<ConnectWay, { kind: "tool" }>, config: PlannotatorConfig, env: NodeJS.ProcessEnv): boolean {
  return way.piHost ? resolvePiInboxTool(config, env, way.piHost) : resolveInboxTool(config, env, way.host);
}

/**
 * Which OpenCode this computer runs, from evidence only: the global config's
 * own shape first (V2's `plugins`, V1's `plugin`), then the commands on PATH
 * (`opencode2` is OpenCode 2, whose package also ships `opencode`; `opencode`
 * alone is OpenCode 1). Undefined when nothing says.
 */
export function openCodeGeneration(e: AgentEnvironment): "1" | "2" | undefined {
  const dir = openCodeConfigDir(e);
  for (const name of ["opencode.json", "opencode.jsonc", "config.json"]) {
    const read = readAgentFile(join(dir, name));
    if (read.kind !== "file") continue;
    try {
      const parsed = JSON.parse(stripJsonComments(read.text)) as { plugin?: unknown; plugins?: unknown };
      if (Array.isArray(parsed.plugins)) return "2";
      if (Array.isArray(parsed.plugin)) return "1";
    } catch {
      // Unreadable: no evidence here.
    }
  }
  if (e.which("opencode2")) return "2";
  if (e.which("opencode")) return "1";
  return undefined;
}

/** Whether Plannotator's OpenCode plugin is listed in the global opencode config: `plugin` (OpenCode 1) or `plugins` (OpenCode 2, strings or `{ package }`). */
export function openCodePluginInstalled(e: AgentEnvironment): boolean {
  const dir = openCodeConfigDir(e);
  const isOurs = (item: unknown) => {
    const spec =
      typeof item === "string"
        ? item
        : Array.isArray(item) && typeof item[0] === "string"
          ? item[0]
          : item && typeof item === "object" && typeof (item as { package?: unknown }).package === "string"
            ? (item as { package: string }).package
            : null;
    return spec !== null && /^@plannotator\/opencode(?:@|$)/.test(spec);
  };
  for (const name of ["opencode.json", "opencode.jsonc", "config.json"]) {
    const read = readAgentFile(join(dir, name));
    if (read.kind !== "file") continue;
    try {
      const parsed = JSON.parse(stripJsonComments(read.text)) as { plugin?: unknown; plugins?: unknown };
      const lists = [parsed.plugin, parsed.plugins].filter(Array.isArray) as unknown[][];
      if (lists.some((list) => list.some(isOurs))) return true;
    } catch {
      // Unreadable: not found here.
    }
  }
  return false;
}

/** DeepSeek Harness's home: `$DSH_HOME` when set, else `~/.dsh` (DSH's own rule; a blank value counts as unset). */
export function dshHome(e: AgentEnvironment): string {
  return envDir(e, "DSH_HOME") ?? join(e.homeDir, ".dsh");
}

/**
 * Whether Plannotator's DeepSeek Harness plugin (`@plannotator/dsh`) is in any
 * DSH profile: `$DSH_HOME/profiles/<name>/package.json` lists it, as `dsh
 * plugin --profile <name> add` writes it. Read only: Plannotator never runs dsh.
 */
export function dshPluginInstalled(e: AgentEnvironment): boolean {
  const profiles = join(dshHome(e), "profiles");
  let names: string[];
  try {
    names = readdirSync(profiles);
  } catch {
    return false;
  }
  return names.some((name) => {
    const read = readAgentFile(join(profiles, name, "package.json"));
    if (read.kind !== "file") return false;
    try {
      const parsed = JSON.parse(read.text) as Record<string, unknown>;
      return ["dependencies", "devDependencies", "optionalDependencies"].some((key) => {
        const deps = parsed[key];
        return !!deps && typeof deps === "object" && Object.hasOwn(deps, "@plannotator/dsh");
      });
    } catch {
      return false;
    }
  });
}

/** Plannotator's Cline plugin package (apps/cline-plugin). */
export const CLINE_PLUGIN_PACKAGE = "@plannotator/cline";

/** Cline's home: `$CLINE_DIR` when set, else `~/.cline` (Cline's own rule; a blank value counts as unset). */
export function clineDir(e: AgentEnvironment): string {
  return envDir(e, "CLINE_DIR") ?? join(e.homeDir, ".cline");
}

/** Whether a package.json (by path) names Plannotator's Cline plugin. */
function namesClinePlugin(manifest: string): boolean {
  const read = readAgentFile(manifest);
  if (read.kind !== "file") return false;
  try {
    return (JSON.parse(read.text) as { name?: unknown }).name === CLINE_PLUGIN_PACKAGE;
  } catch {
    return false;
  }
}

function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/** Whether one Cline plugins folder holds Plannotator's plugin (see clinePluginInstalled). */
function clinePluginsFolderHasPlugin(plugins: string): boolean {
  const installed = join(plugins, "_installed");
  for (const kind of ["npm", "local"]) {
    for (const id of listDir(join(installed, kind))) {
      const root = join(installed, kind, id, "package");
      if (namesClinePlugin(join(root, "node_modules", "@plannotator", "cline", "package.json")) || namesClinePlugin(join(root, "package.json"))) return true;
    }
  }
  for (const entry of listDir(plugins)) {
    if (entry === "_installed" || entry === "node_modules") continue;
    const path = join(plugins, entry);
    if (/\.(?:[cm]?js|ts)$/.test(entry)) {
      // A plugin module copied in as a file: the built bundle names its package (it reads its own version by it).
      const read = readAgentFile(path, 4 * 1024 * 1024);
      if (read.kind === "file" && read.text.includes(`"${CLINE_PLUGIN_PACKAGE}"`)) return true;
    } else if (namesClinePlugin(join(path, "package.json"))) {
      return true;
    }
  }
  return false;
}

/**
 * Whether Plannotator's Cline plugin (`@plannotator/cline`) is in a Cline
 * plugins folder: the global one (`<cline>/plugins`) or the workspace one of
 * the folder this runs in (`<cwd>/.cline/plugins`, `cline plugin install
 * --cwd`). In each: as `cline plugin install` writes it,
 * `_installed/npm/<id>/package/node_modules/@plannotator/cline` for
 * `npm:@plannotator/cline` and `_installed/local/<id>/package` for a local
 * folder; or copied in by hand, as a module file naming the package or a
 * folder whose package.json does. Git, official and remote installs are not
 * looked for. Read only: Plannotator never runs cline.
 */
export function clinePluginInstalled(e: AgentEnvironment, cwd: string = process.cwd()): boolean {
  const global = join(clineDir(e), "plugins");
  const workspace = resolve(cwd, ".cline", "plugins");
  return clinePluginsFolderHasPlugin(global) || (workspace !== global && clinePluginsFolderHasPlugin(workspace));
}

export const OPENCLAW_PLUGIN_PACKAGE = "@plannotator/openclaw";

export function openclawStateDir(e: AgentEnvironment): string {
  const explicit = envDir(e, "OPENCLAW_STATE_DIR");
  if (explicit) return explicit;
  const home = envDir(e, "OPENCLAW_HOME") ?? e.homeDir;
  const profile = e.env.OPENCLAW_PROFILE?.trim().toLowerCase();
  return join(home, profile && profile !== "default" ? `.openclaw-${profile}` : ".openclaw");
}

function namesOpenClawPlugin(manifest: string): boolean {
  const read = readAgentFile(manifest);
  if (read.kind !== "file") return false;
  try {
    return (JSON.parse(read.text) as { name?: unknown }).name === OPENCLAW_PLUGIN_PACKAGE;
  } catch {
    return false;
  }
}

export function openclawPluginInstalled(e: AgentEnvironment): boolean {
  const state = openclawStateDir(e);
  const projects = join(state, "npm", "projects");
  if (listDir(projects).some((project) => namesOpenClawPlugin(join(projects, project, "node_modules", "@plannotator", "openclaw", "package.json")))) return true;
  const extensions = join(state, "extensions");
  return listDir(extensions).some((id) => namesOpenClawPlugin(join(extensions, id, "package.json")));
}

/** What Plannotator's Amp plugin file carries once it holds the Inbox connection (apps/amp-plugin/plannotator.ts); an older copy has no tool. */
export const AMP_PLUGIN_INBOX_MARK = '"inbox", "connection", "--host", "amp"';

/**
 * Plannotator's Amp plugin with the Inbox connection, in Amp's own plugins folder. Read only. Never a project's
 * `.amp/plugins`: the Inbox's working folder is wherever it was started, and the way must not change with it.
 */
export function ampPluginInstalled(e: AgentEnvironment): boolean {
  const read = readAgentFile(join(xdgConfigHome(e), "amp", "plugins", "plannotator.ts"), 4 * 1024 * 1024);
  return read.kind === "file" && read.text.includes(AMP_PLUGIN_INBOX_MARK);
}

const CLAUDE_PLUGIN_ID = /^plannotator@/;

/** One Claude Code settings file, parsed (null: missing or unreadable). */
function readClaudeSettings(path: string): { enabledPlugins?: unknown; env?: unknown } | null {
  const read = readAgentFile(path);
  if (read.kind !== "file") return null;
  try {
    const parsed = JSON.parse(stripJsonComments(read.text)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as { enabledPlugins?: unknown; env?: unknown }) : null;
  } catch {
    return null;
  }
}

/** `enabledPlugins` in one Claude Code settings file: true or false when it names Plannotator's plugin, else undefined. */
function claudeSettingsPluginState(settings: { enabledPlugins?: unknown } | null): boolean | undefined {
  const enabled = settings?.enabledPlugins;
  if (!enabled || typeof enabled !== "object") return undefined;
  const ours = Object.entries(enabled).filter(([id, on]) => CLAUDE_PLUGIN_ID.test(id) && typeof on === "boolean");
  if (ours.some(([, on]) => on === true)) return true;
  return ours.length > 0 ? false : undefined;
}

/** A Claude Code settings scope, by Claude's precedence: managed, then the project's local and shared files, then the user's. */
export type ClaudeSettingsScope = "managed" | "local" | "project" | "user";

/**
 * Where a launch folder's Claude Code project settings are: `project`, the folder Claude starts in (its
 * `.claude/settings.json`); `local`, the folder whose `.claude/settings.local.json` Claude reads (the repository's
 * root, a linked worktree's main checkout, or the folder itself).
 */
export type ClaudeProjectSettingsDirs = { project: string; local: string };

/** The most a project's Claude Code settings file may be for the Inbox to read it. */
export const CLAUDE_PROJECT_SETTINGS_MAX_BYTES = 256 * 1024;

/**
 * One of a project's Claude Code settings files (`<dir>/.claude/<name>`), parsed, or null: missing, too big, not
 * JSON, or a symlink (of the file or of `.claude`) that leads out of `dir`. Read only.
 */
function readClaudeProjectSettings(dir: string, name: string): { enabledPlugins?: unknown; env?: unknown } | null {
  const path = join(dir, ".claude", name);
  const inside = placeKey(dir);
  const real = placeKey(path);
  if (!real.startsWith(inside.endsWith(sep) ? inside : `${inside}${sep}`)) return null;
  const read = readAgentFile(real, CLAUDE_PROJECT_SETTINGS_MAX_BYTES);
  if (read.kind !== "file") return null;
  try {
    const parsed = JSON.parse(stripJsonComments(read.text)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as { enabledPlugins?: unknown; env?: unknown }) : null;
  } catch {
    return null;
  }
}

/**
 * Claude Code's settings scopes the Inbox can read, strongest first: managed, then (for a launch folder) the
 * project's `settings.local.json` and `settings.json`, then the user's settings.local.json and settings.json.
 * Without `project` (Settings → Agents, which has no folder): managed and the user's only.
 */
function claudeSettingsScopes(e: AgentEnvironment, project: ClaudeProjectSettingsDirs | null = null): { scope: ClaudeSettingsScope; settings: { enabledPlugins?: unknown; env?: unknown } | null }[] {
  const managed = claudeManagedSettingsPath(e);
  return [
    ...(managed ? [{ scope: "managed" as const, settings: readClaudeSettings(managed) }] : []),
    ...(project
      ? [
          { scope: "local" as const, settings: readClaudeProjectSettings(project.local, "settings.local.json") },
          { scope: "project" as const, settings: readClaudeProjectSettings(project.project, "settings.json") },
        ]
      : []),
    { scope: "user" as const, settings: readClaudeSettings(join(claudeConfigDir(e), "settings.local.json")) },
    { scope: "user" as const, settings: readClaudeSettings(join(claudeConfigDir(e), "settings.json")) },
  ];
}

/**
 * The plugin's state from the scopes (strongest first) and the registry: the
 * strongest scope that names it decides (managed settings turning it off win
 * over everything; a project's true wins over the user's false, and its false
 * over the user's true), else the registry. Pure.
 */
export function claudePluginStateFromScopes(
  scopes: readonly { scope: ClaudeSettingsScope; on: boolean | undefined }[],
  registered: boolean,
): { state: "enabled" | "disabled" | "absent"; managed: boolean } {
  const decided = scopes.find((scope) => scope.on !== undefined);
  if (decided) return { state: decided.on ? "enabled" : "disabled", managed: decided.scope === "managed" };
  return { state: registered ? "enabled" : "absent", managed: false };
}

/**
 * What the person's own Claude Code setup says about permission modes, read-only (the values below only,
 * nothing else kept), from the same sources Claude Code 2.1.314 reads:
 * - consent: `skipDangerousModePermissionPrompt` in managed or user `settings.json`, or
 *   `bypassPermissionsModeAccepted` in the global config (`~/.claude.json`, `$CLAUDE_CONFIG_DIR/.claude.json`).
 *   Never a project's or a `--settings` file's (Claude says those do not count), and the Inbox never writes it.
 * - disabled: `permissions.disableBypassPermissionsMode: "disable"` (that value only) in any settings Claude
 *   merges: managed, the user's `settings.json`, and the launch folder's `.claude/settings{,.local}.json`
 *   (Claude never reads `~/.claude/settings.local.json` for a session in another folder).
 * - defaultMode: `permissions.defaultMode`, the strongest scope that sets one (managed, the folder's local and
 *   shared settings, then the user's); a folder's `bypassPermissions` is skipped, as Claude ignores it.
 * `folder` is the launch's folder; Settings → Agents passes none (the person's own files only).
 */
export function claudeBypassSetup(e: AgentEnvironment, folder: string | null = null): { consent: boolean; disabled: boolean; defaultMode: string | null } {
  const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
  const permissions = (settings: unknown) => record(record(settings).permissions);
  const managedPath = claudeManagedSettingsPath(e);
  const managed = managedPath ? readClaudeSettings(managedPath) : null;
  const user = readClaudeSettings(join(claudeConfigDir(e), "settings.json"));
  const projectLocal = folder ? readClaudeSettings(join(folder, ".claude", "settings.local.json")) : null;
  const project = folder ? readClaudeSettings(join(folder, ".claude", "settings.json")) : null;
  const disabled = [managed, user, projectLocal, project].some((settings) => permissions(settings).disableBypassPermissionsMode === "disable");
  const global = readAgentFile(claudeGlobalConfigPath(e));
  let accepted = false;
  if (global.kind === "file") {
    try {
      accepted = record(JSON.parse(global.text)).bypassPermissionsModeAccepted === true;
    } catch {
      accepted = false;
    }
  }
  const consent = accepted || [managed, user].some((settings) => record(settings).skipDangerousModePermissionPrompt === true);
  const modeOf = (settings: unknown, fromFolder: boolean): string | null => {
    const mode = permissions(settings).defaultMode;
    if (typeof mode !== "string" || mode.trim() === "") return null;
    return fromFolder && mode.trim() === "bypassPermissions" ? null : mode.trim();
  };
  const defaultMode = modeOf(managed, false) ?? modeOf(projectLocal, true) ?? modeOf(project, true) ?? modeOf(user, false);
  return { consent, disabled, defaultMode };
}

/** Claude Code's managed (enterprise) settings file, per platform. */
function claudeManagedSettingsPath(e: AgentEnvironment): string | null {
  // A test's agents never read the machine's own managed settings.
  if (process.env.PLANNOTATOR_TEST_SANDBOX) return null;
  if (e.platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  if (e.platform === "linux") return "/etc/claude-code/managed-settings.json";
  if (e.platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-settings.json";
  return null;
}

/** Whether Claude Code's plugin registry (`plugins/installed_plugins.json`, v2 `{ plugins: { id: [...] } }` or the v1 object) records Plannotator's plugin. */
function claudePluginRegistered(e: AgentEnvironment): boolean {
  const read = readAgentFile(join(claudeConfigDir(e), "plugins", "installed_plugins.json"));
  if (read.kind !== "file") return false;
  try {
    const parsed = JSON.parse(read.text) as { plugins?: Record<string, unknown> } & Record<string, unknown>;
    const table = parsed.plugins && typeof parsed.plugins === "object" ? parsed.plugins : parsed;
    return Object.entries(table).some(([id, value]) => CLAUDE_PLUGIN_ID.test(id) && (Array.isArray(value) ? value.length > 0 : !!value && typeof value === "object"));
  } catch {
    return false;
  }
}

/**
 * Whether Plannotator's Claude Code plugin is enabled for this user: a
 * settings scope the Inbox can see (user `settings.json` and
 * `settings.local.json`, managed settings) enables it, or Claude Code's plugin
 * registry records it and no scope turns it off. With `project` (a launch
 * folder's settings, see ClaudeProjectSettingsDirs) that folder's local and
 * shared settings count too, by Claude's precedence. `claude --plugin-dir` is
 * not visible here; the window counts a live Claude Code session as connected
 * for that.
 */
export function claudeCodePluginEnabled(e: AgentEnvironment, project: ClaudeProjectSettingsDirs | null = null): boolean {
  return claudeCodePluginStatus(e, project).state === "enabled";
}

/**
 * Plannotator's Claude Code plugin: `enabled` (see claudeCodePluginEnabled),
 * `disabled` (a settings scope turns it off by name, as `claude plugin
 * disable` does: the person's choice), or `absent`.
 */
export function claudeCodePluginState(e: AgentEnvironment): "enabled" | "disabled" | "absent" {
  return claudeCodePluginStatus(e).state;
}

/** claudeCodePluginState, and whether managed (enterprise) settings decided it. */
export function claudeCodePluginStatus(e: AgentEnvironment, project: ClaudeProjectSettingsDirs | null = null): { state: "enabled" | "disabled" | "absent"; managed: boolean } {
  const scopes = claudeSettingsScopes(e, project).map(({ scope, settings }) => ({ scope, on: claudeSettingsPluginState(settings) }));
  return claudePluginStateFromScopes(scopes, claudePluginRegistered(e));
}

/**
 * `PLANNOTATOR_CLAUDE_MOD` as Claude Code's own process sees it: the `env`
 * block of its settings (the strongest scope that sets it), else this
 * process's environment (the shell that started the Inbox may be the one that
 * starts Claude Code). Undefined when nothing sets it.
 */
function claudeCodeModEnv(e: AgentEnvironment): string | undefined {
  for (const { settings } of claudeSettingsScopes(e)) {
    const env = settings?.env;
    if (env && typeof env === "object") {
      const value = (env as Record<string, unknown>).PLANNOTATOR_CLAUDE_MOD;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
    }
  }
  return e.env.PLANNOTATOR_CLAUDE_MOD;
}

/**
 * Whether the Claude Code mod, which registers the `plannotator_inbox` tool,
 * is on, with the mod's own precedence: `PLANNOTATOR_CLAUDE_MOD` (Claude
 * Code's settings `env`, else this process's environment), then config.json
 * `claudeCodeMod`. Off, Claude Code has no Inbox tool even with the plugin.
 */
export function claudeCodeModOn(e: AgentEnvironment): boolean {
  const value = claudeCodeModEnv(e);
  return resolveClaudeCodeMod(loadConfig(), value === undefined ? {} : { PLANNOTATOR_CLAUDE_MOD: value });
}

/** Claude Code's Inbox tool is on: the plugin's mod is on and `inboxTool` allows it. */
export function claudeCodeInboxToolOn(e: AgentEnvironment): boolean {
  return claudeCodeModOn(e) && resolveInboxTool(loadConfig(), e.env as NodeJS.ProcessEnv, "claude-code");
}

/**
 * Each CLI's own `--version` line, so a program that only shares the name
 * (cln's `pi` printing digits, amp.rs) is never handed an `mcp add`, and a
 * build older than its `mcp add` is left to the person: Pi before 0.99 (no
 * `pi mcp`: it would read the words as a chat prompt and run a model turn),
 * Codex CLI before 0.35.0 (`codex mcp add` landed in rust-v0.35.0, Sep 2025)
 * and Gemini CLI before 0.1.19 (`gemini mcp add`, Aug 2025). Qwen Code's
 * settings.json is edited by Plannotator itself, so any Qwen Code version
 * will do; the line only tells Qwen Code from another `qwen`. Read with no
 * stdin, under the limit.
 */
const VERSION_SHAPES: Record<string, { line: RegExp; min?: [number, number, number]; older?: string; manual: string }> = {
  codex: {
    line: /^codex-cli (\d+)\.(\d+)\.(\d+)\b/,
    min: [0, 35, 0],
    older: "Codex CLI before 0.35 has no `codex mcp add`; update Codex, or add plannotator-inbox to its config.toml by hand",
    manual: "this codex did not answer like Codex CLI",
  },
  gemini: {
    line: /^(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?$/,
    min: [0, 1, 19],
    older: "Gemini CLI before 0.1.19 has no `gemini mcp add`; update Gemini CLI, or add plannotator-inbox to its settings.json by hand",
    manual: "this gemini did not answer like Gemini CLI",
  },
  qwen: {
    line: /^(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?$/,
    manual: "this qwen did not answer like Qwen Code",
  },
  devin: { line: /^devin (\d+)\.(\d+)\.(\d+)\b/, manual: "this devin did not answer like Devin" },
  amp: { line: /^(\d+)\.(\d+)\.(\d+)-g[0-9a-f]+\b/, manual: "this amp did not answer like Sourcegraph Amp" },
  pi: {
    line: /^(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?$/,
    min: [0, 99, 0],
    manual: "Pi before 0.99 has no `pi mcp`; update Pi, or add plannotator-inbox to ~/.pi/agent/mcp.json by hand",
  },
};

async function cliWay(
  e: AgentEnvironment,
  bin: string,
  add: (command: readonly string[]) => string[],
  remove: string[],
  timeoutMs: number,
  probe: boolean,
): Promise<ConnectWay> {
  const path = e.which(bin);
  if (!path) return { kind: "manual", why: `${bin} is not on PATH` };
  if (probe) {
    const refused = await versionRefusal(e, bin, path, timeoutMs);
    if (refused) return { kind: "manual", why: refused };
  }
  return { kind: "cli", bin, add, remove };
}

/**
 * Ask a CLI its `--version` (VERSION_SHAPES) before anything is written for
 * it: why it is left to the person (not the CLI it is named for, or older
 * than its `mcp add`), or null. `cwd`: the folder it runs in.
 */
async function versionRefusal(e: AgentEnvironment, bin: string, path: string, timeoutMs: number, cwd?: string): Promise<string | null> {
  const shape = VERSION_SHAPES[bin];
  if (!shape) return null;
  const ran = await agentVersionRun(e, path, { timeoutMs: Math.min(timeoutMs, 5_000), ...(cwd ? { cwd } : {}) });
  const line = ran.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  const match = ran.exitCode === 0 && !ran.timedOut ? shape.line.exec(line) : null;
  if (!match) return shape.manual;
  if (shape.min) {
    const version = [Number(match[1]), Number(match[2]), Number(match[3])];
    const [a, b, c] = shape.min;
    const older = version[0]! < a || (version[0] === a && (version[1]! < b || (version[1] === b && version[2]! < c)));
    if (older) return shape.older ?? shape.manual;
  }
  return null;
}

/** How long a CLI's `--version` answer is reused (one connect run asks it once, however many steps need it). */
const VERSION_ANSWER_TTL_MS = 60_000;
const versionAnswers = new Map<string, { at: number; answer: Promise<AgentRunResult> }>();

/** The same program (its path, size, change time and inode), folder and environment: the same `--version` answer. */
function versionAnswerKey(e: AgentEnvironment, path: string, cwd?: string): string {
  let stamp = "";
  try {
    const stat = statSync(path);
    stamp = `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
  } catch {
    // Not there: asked as it is (the run says why).
  }
  return JSON.stringify([path, stamp, cwd ?? null, e.platform, e.homeDir, e.env]);
}

/**
 * `<path> --version`, answered once per minute for the same program (its
 * path, size and change time) and the same environment, so the connect step
 * and Qwen's trusted-sender check ask once. A run that timed out is not kept.
 */
export function agentVersionRun(e: AgentEnvironment, path: string, options: { timeoutMs: number; signal?: AbortSignal; cwd?: string }): Promise<AgentRunResult> {
  const key = versionAnswerKey(e, path, options.cwd);
  const at = Date.now();
  for (const [old, value] of versionAnswers) if (at - value.at > VERSION_ANSWER_TTL_MS) versionAnswers.delete(old);
  const kept = versionAnswers.get(key);
  if (kept) return kept.answer;
  const answer = e.run([path, "--version"], options);
  versionAnswers.set(key, { at, answer });
  void answer.then((result) => {
    if (result.timedOut || result.exitCode === 127) versionAnswers.delete(key);
  });
  return answer;
}

/** Qwen Code's settings.json: JSON with comments, edited by Plannotator itself; a read-only one is left alone. */
const QWEN_SETTINGS_RULES: JsonFileRules = { comments: true, keepReadOnly: true };

const MUSE_SETTINGS_RULES: JsonFileRules = { seed: INBOX_MUSE_SETTINGS_SEED };

/**
 * Qwen Code is connected by editing its user settings.json directly, never
 * with `qwen mcp add` / `remove`: those write back every MCP server with its
 * `$VAR` / `${VAR}` values expanded (a token kept in the environment would
 * land in the file as plain text). A `qwen` on PATH is asked its version
 * first (run in the home folder, so Qwen never touches a project's
 * `.qwen/settings.json`), so another program named `qwen` is not taken for
 * it. A relative `QWEN_HOME` names a different folder in every project, so
 * that is left to the person.
 */
async function qwenWay(e: AgentEnvironment, probe: boolean): Promise<ConnectWay> {
  if (qwenHomeIsRelative(e.env, e.homeDir)) {
    return { kind: "manual", why: "QWEN_HOME is a relative path, so Qwen Code's folder depends on where it runs; add plannotator-inbox to its settings.json by hand" };
  }
  const path = e.which("qwen");
  if (path && probe) {
    const refused = await versionRefusal(e, "qwen", path, INBOX_CONNECT_AGENT_TIMEOUT_MS, e.homeDir);
    if (refused) return { kind: "manual", why: refused };
  }
  return { kind: "json", keys: ["mcpServers"], json: QWEN_SETTINGS_RULES };
}

export const AGENT_SPECS: readonly AgentSpec[] = [
  {
    id: "claude-code",
    // The plugin, or `claude` on PATH without it (the first-run screen offers the plugin's install command).
    detect: (e) => claudeCodePluginEnabled(e) || !!e.which("claude"),
    way: async () => ({ kind: "none" }),
    file: () => null,
    raw: () => null,
  },
  {
    id: "codex",
    detect: (e) => !!e.which("codex") || codexHomeHasUserConfig(e),
    way: (e, probe) => cliWay(e, "codex", (cmd) => ["mcp", "add", NAME, "--", ...cmd], ["mcp", "remove", NAME], INBOX_CONNECT_AGENT_TIMEOUT_MS, probe === true),
    file: (e) => join(codexHome(e), "config.toml"),
    raw: (e, read) => rawCodexEntry(join(codexHome(e), "config.toml"), read),
    remove: { bin: "codex", args: ["mcp", "remove", NAME] },
  },
  {
    id: "gemini",
    detect: (e) => !!e.which("gemini") || isDir(geminiDir(e)),
    way: (e, probe) => cliWay(e, "gemini", (cmd) => ["mcp", "add", "-s", "user", NAME, ...cmd], ["mcp", "remove", "-s", "user", NAME], INBOX_CONNECT_AGENT_TIMEOUT_MS, probe === true),
    file: (e) => join(geminiDir(e), "settings.json"),
    raw: (e, read) => rawJsonEntry(join(geminiDir(e), "settings.json"), ["mcpServers"], true, read),
    remove: { bin: "gemini", args: ["mcp", "remove", "-s", "user", NAME] },
  },
  {
    id: "qwen",
    detect: (e) => !!e.which("qwen") || isDir(qwenDir(e)),
    way: (e, probe) => qwenWay(e, probe === true),
    file: (e) => join(qwenDir(e), "settings.json"),
    raw: (e, read) => rawJsonEntry(join(qwenDir(e), "settings.json"), ["mcpServers"], true, read),
  },
  {
    id: "cursor",
    detect: (e) => isDir(join(e.homeDir, ".cursor")) || !!e.which("cursor") || !!e.which("cursor-agent"),
    way: async () => ({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(e.homeDir, ".cursor", "mcp.json"),
    raw: (e, read) => rawJsonEntry(join(e.homeDir, ".cursor", "mcp.json"), ["mcpServers"], false, read),
  },
  {
    id: "windsurf",
    detect: (e) => !!e.which("devin"),
    way: (e, probe) => cliWay(e, "devin", (cmd) => ["mcp", "add", "-s", "user", NAME, "--", ...cmd], ["mcp", "remove", "-s", "user", NAME], INBOX_CONNECT_AGENT_TIMEOUT_MS, probe === true),
    file: (e) => devinEntry(e).file,
    raw: (e, read) => devinEntry(e, read).raw,
    remove: { bin: "devin", args: ["mcp", "remove", "-s", "user", NAME] },
  },
  {
    id: "amp",
    detect: (e) => ampPluginInstalled(e) || !!e.which("amp"),
    way: (e, probe) =>
      ampPluginInstalled(e)
        ? Promise.resolve({ kind: "tool", host: "amp" } as ConnectWay)
        : cliWay(e, "amp", (cmd) => ["mcp", "add", NAME, "--", ...cmd], ["mcp", "remove", NAME], INBOX_CONNECT_AGENT_TIMEOUT_MS, probe === true),
    file: (e) => join(xdgConfigHome(e), "amp", "settings.json"),
    raw: (e, read) => rawJsonEntry(join(xdgConfigHome(e), "amp", "settings.json"), ["amp.mcpServers"], true, read),
    remove: { bin: "amp", args: ["mcp", "remove", NAME] },
  },
  {
    id: "cline",
    detect: (e) => clinePluginInstalled(e) || !!e.which("cline"),
    // With Plannotator's plugin: its tool, and the wake (apps/cline-plugin). Without it, Cline CLI's `mcp add` and its
    // config file are not verified (and a positional word can start a task), so a person adds the plugin or the server.
    way: async (e) =>
      clinePluginInstalled(e)
        ? { kind: "tool", host: "cline" }
        : { kind: "manual", why: `add Plannotator's Cline plugin (cline plugin install npm:${CLINE_PLUGIN_PACKAGE}), or the server in Cline's MCP settings` },
    file: () => null,
    raw: () => null,
  },
  {
    id: "kiro",
    detect: (e) => !!e.which("kiro-cli") || isDir(join(e.homeDir, ".kiro")),
    way: async () => ({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(e.homeDir, ".kiro", "settings", "mcp.json"),
    raw: (e, read) => rawJsonEntry(join(e.homeDir, ".kiro", "settings", "mcp.json"), ["mcpServers"], false, read),
  },
  {
    id: "pi",
    detect: (e) => piExtensionInstalled(e) || !!e.which("pi"),
    way: (e, probe) =>
      piExtensionInstalled(e)
        ? Promise.resolve({ kind: "tool", host: "pi" } as ConnectWay)
        : cliWay(e, "pi", (cmd) => ["mcp", "add", NAME, "--", ...cmd], ["mcp", "remove", NAME], INBOX_CONNECT_AGENT_TIMEOUT_MS, probe === true),
    file: (e) => join(piAgentDir(e), "mcp.json"),
    raw: (e, read) => rawJsonEntry(join(piAgentDir(e), "mcp.json"), ["mcpServers"], true, read),
    remove: { bin: "pi", args: ["mcp", "remove", NAME] },
  },
  {
    // Oh My Pi: Plannotator's Pi extension, installed as an OMP plugin. Its own agent, apart from Pi (another
    // command, another plugin folder, the tool on by default). Its sessions still reach the Inbox as Pi's.
    id: "oh-my-pi",
    detect: (e) => !!e.which("omp") || ompExtensionVersion(e) !== null,
    way: async (e) => ompWay(e),
    file: () => null,
    raw: () => null,
  },
  {
    id: "opencode",
    detect: (e) => openCodePluginInstalled(e) || !!e.which("opencode") || !!e.which("opencode2"),
    // Without the plugin: opencode.json may be JSONC and per project, so a person adds it.
    way: async (e) => (openCodePluginInstalled(e) ? { kind: "tool", host: "opencode" } : { kind: "manual", why: "add Plannotator's OpenCode plugin, or the server to opencode.json" }),
    file: () => null,
    raw: () => null,
  },
  {
    // DeepSeek Harness: only through Plannotator's plugin. Over MCP the Inbox cannot tell its sessions apart
    // (DSH's MCP client strips every DSH_* variable), so a person adds the plugin; Plannotator never runs dsh.
    id: "dsh",
    // DSH's own folder, never `dsh` on PATH: Debian and Ubuntu ship an unrelated `dsh` (distributed shell). Never run.
    detect: (e) => dshPluginInstalled(e) || isDir(join(dshHome(e), "profiles")),
    way: async (e) => (dshPluginInstalled(e) ? { kind: "tool", host: "dsh" } : { kind: "manual", why: "add Plannotator's DeepSeek Harness plugin (dsh plugin --profile <profile> add @plannotator/dsh)" }),
    file: () => null,
    raw: () => null,
  },
  {
    id: "muse",
    detect: (e) => !!e.which(INBOX_MUSE_BIN) || isDir(museDir(e)),
    way: async (e) => ({ kind: "json", keys: museKeys(museSettings(e)), json: MUSE_SETTINGS_RULES, entry: museMcpEntry }),
    file: (e) => museSettings(e),
    raw: (e, read) => rawJsonEntry(museSettings(e), museKeys(museSettings(e)), false, read),
  },
  {
    id: "openclaw",
    detect: (e) => openclawPluginInstalled(e) || !!e.which("openclaw") || isDir(openclawStateDir(e)),
    way: async (e) =>
      openclawPluginInstalled(e)
        ? { kind: "tool", host: "openclaw" }
        : { kind: "manual", why: `add Plannotator's OpenClaw plugin (openclaw plugins install ${OPENCLAW_PLUGIN_PACKAGE})` },
    file: () => null,
    raw: () => null,
  },
  {
    id: "hermes",
    detect: (e) => hermesPluginInstalled(e) || hermesFound(e),
    way: async (e) =>
      hermesPluginInstalled(e)
        ? { kind: "tool", host: "hermes", then: { bin: "hermes", args: HERMES_WAKE_GRANT, done: hermesWakeGranted, setting: HERMES_WAKE_SETTING, undo: HERMES_WAKE_UNDO_LINE } }
        : { kind: "manual", why: `add Plannotator's Hermes Agent plugin (${HERMES_PLUGIN_INSTALL})` },
    file: () => null,
    raw: () => null,
  },
  {
    // Antigravity: the agy CLI, the App and the IDE all read one MCP file. Each product makes its own data folder
    // under ~/.gemini at its first run. The file is plain JSON (it may be there and empty).
    id: "antigravity",
    detect: (e) => !!e.which("agy") || ANTIGRAVITY_DATA_FOLDERS.some((name) => isDir(join(e.homeDir, ".gemini", name))),
    way: async () => ({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => antigravityMcpConfig(e),
    raw: (e, read) => rawJsonEntry(antigravityMcpConfig(e), ["mcpServers"], false, read),
  },
  {
    id: "claude-app",
    detect: (e) => isDir(claudeAppDir(e)),
    way: async () => ({ kind: "json", keys: ["mcpServers"] }),
    file: (e) => join(claudeAppDir(e), "claude_desktop_config.json"),
    raw: (e, read) => rawJsonEntry(join(claudeAppDir(e), "claude_desktop_config.json"), ["mcpServers"], false, read),
  },
];

export function agentSpec(id: InboxAgentId): AgentSpec {
  return AGENT_SPECS.find((spec) => spec.id === id)!;
}

/** One agent's entry, read only, judged against the commands that count as ours. */
export function readAgentEntry(id: InboxAgentId, e: AgentEnvironment, ours: readonly (readonly string[])[], heuristic = false): InboxEntryRead | null {
  const raw = agentSpec(id).raw(e);
  return raw === null ? null : classify(raw, ours, heuristic);
}

// ---------------------------------------------------------------------------
// Writing one JSON key

/**
 * What an add changed, as text: the file was `prefix + before + suffix` and
 * became `prefix + after + suffix`. Kept on the record so removal gives the
 * file back byte for byte (an empty file stays empty, a final newline or its
 * absence stays, a container Plannotator created goes) while `after` is
 * still in the file untouched.
 */
export interface JsonEntryUndo {
  before: string;
  after: string;
}

type WriteOutcome = { ok: true; changed: boolean; undo?: JsonEntryUndo } | { ok: false; reason: string };

/** Delete a file Plannotator created once it holds nothing but the empty containers along `keys`. */
function deleteIfOnlyOurs(path: string, keys: readonly string[], seed: Readonly<Record<string, unknown>> = {}): void {
  const read = readAgentFile(path);
  if (read.kind !== "file") return;
  let skeleton: unknown = {};
  for (const key of [...keys].reverse()) skeleton = { [key]: skeleton };
  skeleton = { ...seed, ...(skeleton as Record<string, unknown>) };
  try {
    if (read.text.trim() && JSON.stringify(JSON.parse(read.text)) !== JSON.stringify(skeleton)) return;
    rmSync(read.target, { force: true });
  } catch {
    // Not plain JSON any more, or not removable: left as it is.
  }
}

/** Whether a file may be written: its mode has the owner's write bit and this process may write it. */
function writableFile(target: string, mode: number): boolean {
  if ((mode & 0o200) === 0) return false;
  try {
    accessSync(target, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The smallest middle span that differs between two texts. */
function textChange(original: string, next: string): JsonEntryUndo {
  let start = 0;
  while (start < original.length && start < next.length && original[start] === next[start]) start++;
  let end = 0;
  while (end < original.length - start && end < next.length - start && original[original.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { before: original.slice(start, original.length - end), after: next.slice(start, next.length - end) };
}

/**
 * Undo an add exactly: `after` appears once in `text` (the entry as written,
 * untouched) and putting `before` back leaves a file without the entry. Null
 * when that cannot be done; the caller then cuts the entry alone.
 */
function undoJsonEntry(text: string, undo: JsonEntryUndo | undefined, keys: readonly string[], comments: boolean): string | null {
  if (!undo || !undo.after || !undo.after.includes(JSON.stringify(NAME))) return null;
  const first = text.indexOf(undo.after);
  if (first < 0 || text.indexOf(undo.after, first + 1) >= 0) return null;
  const restored = text.slice(0, first) + undo.before + text.slice(first + undo.after.length);
  if (!restored.trim()) return restored;
  try {
    return at(JSON.parse(comments ? stripJsonComments(restored) : restored), [...keys, NAME]) === undefined ? restored : null;
  } catch {
    return null;
  }
}

/**
 * Add (`value`) or remove (`undefined`) `plannotator-inbox` at `keys` in a
 * JSON file, losslessly (json-edit.ts: only that member's text changes;
 * anything else is refused, with the reason), atomically, written at a
 * symlink's target, a no-op when nothing changes. `ours`: the commands a
 * removal may take away; an entry running anything else is never replaced or
 * removed. `rules`: comments allowed, a read-only file kept.
 */
export function writeJsonEntry(
  path: string,
  keys: readonly string[],
  value: Record<string, unknown> | undefined,
  ours: readonly (readonly string[])[] = value ? [entryArgv(value) ?? []] : [],
  undo?: JsonEntryUndo,
  rules: JsonFileRules = {},
): WriteOutcome {
  const comments = rules.comments === true;
  const read = readAgentFile(path);
  if (read.kind === "refused") return { ok: false, reason: `${path} can't be edited (${read.reason})` };
  if (read.kind === "missing" && value === undefined) return { ok: true, changed: false };
  const original = read.kind === "file" ? read.text : "";
  const start = !original.trim() && value !== undefined && rules.seed ? `${JSON.stringify(rules.seed, null, 2)}\n` : original;
  if (original.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(comments ? stripJsonComments(original) : original);
    } catch {
      return { ok: false, reason: `${path} is not ${comments ? "valid" : "plain"} JSON, so Plannotator left it as it was` };
    }
    const current = at(parsed, [...keys, NAME]);
    if (current !== undefined) {
      const owned = ownsEntry(entryArgv(current), ours, false);
      if (value !== undefined) return owned ? { ok: true, changed: false } : { ok: false, reason: `${path} has its own ${NAME} entry` };
      if (!owned) return { ok: false, reason: `${path} has a ${NAME} entry Plannotator did not write` };
    } else if (value === undefined) return { ok: true, changed: false };
  }
  const undone = value === undefined ? undoJsonEntry(original, undo, keys, comments) : null;
  const edit =
    undone !== null
      ? { ok: true as const, changed: true, text: undone }
      : value === undefined
        ? removeJsonMember(original, keys, NAME, { comments })
        : addJsonMember(start, keys, NAME, value, { comments });
  if (!edit.ok) return { ok: false, reason: `${path} can't be edited without reshaping it (${edit.reason}), so Plannotator left it as it was` };
  if (!edit.changed) return { ok: true, changed: false };
  if (rules.keepReadOnly && read.kind === "file" && !writableFile(read.target, read.mode)) {
    return { ok: false, reason: `${path} is read-only, so Plannotator left it as it was` };
  }
  try {
    writeAgentFileAtomic(read.target, withBom(edit.text, read.kind === "file" && read.bom), read.kind === "file" ? read.mode : 0o600);
  } catch (error) {
    return { ok: false, reason: `${path} can't be written (${describeFsError(error)})` };
  }
  // A file Plannotator created holds nothing else once the entry goes: its undo is "no file".
  return value === undefined || read.kind !== "file" ? { ok: true, changed: true } : { ok: true, changed: true, undo: textChange(original, edit.text) };
}

// ---------------------------------------------------------------------------
// Records: inbox/agents.json

export interface InboxAgentRecord {
  /**
   * added: Plannotator connected it. found: it already reached the Inbox.
   * foreign: its `plannotator-inbox` runs something else. off: the person
   * turned it off (Settings, or `inboxTool` false).
   */
  state: "added" | "found" | "foreign" | "off";
  reach: "mcp" | "tool";
  /** The file the entry is in (null: the tool switch, or a file Plannotator does not know). */
  path: string | null;
  /** The argv written, for an entry Plannotator added. */
  command?: string[];
  /** A JSON add's exact change, so removal gives the file back byte for byte (writeJsonEntry). */
  undo?: JsonEntryUndo;
  /** Entries Plannotator added in other files that a move could not take back out: uninstall removes them too. */
  strays?: { path: string; command?: string[]; undo?: JsonEntryUndo; created?: boolean }[];
  /** Plannotator created the JSON file: removal deletes it when nothing but the empty containers is left. */
  created?: boolean;
  at: string;
  /** An `added`/`found` entry that is no longer there: never added back by itself. */
  removed_outside_at?: string;
}

export interface InboxAgentsFile {
  v: 1;
  /** When the first run connected something. */
  first_connected_at?: string;
  agents: Partial<Record<InboxAgentId, InboxAgentRecord>>;
  /** The last run's report, for the window's one-line card. `seen` once the person closed it. */
  last_report?: InboxConnectReport & { seen?: boolean };
  /** Each agent's last failure reason, so a lasting one is said once (the run still tries again). */
  failures?: Partial<Record<InboxAgentId, string>>;
  /** Each agent's last "connect it by hand" reason, so it is said once (said again when it changes). */
  manual_said?: Partial<Record<InboxAgentId, string>>;
  /** Each agent last said to be connected in another file than the environment names (`recorded -> now`): said once. */
  elsewhere_said?: Partial<Record<InboxAgentId, string>>;
  /**
   * An install the connect step ran that did not finish connecting the agent (Oh My Pi's `omp plugin install`), under
   * which Plannotator (`version`) and with what was there (`seen`): not run again at each start until either changes,
   * so a release npm does not carry yet is not fetched at every start. Settings' switch runs it whatever this says.
   */
  install_failed?: Partial<Record<InboxAgentId, { version: string; seen: string | null; reason: string }>>;
  /** What the shared `inboxTool` key held before Settings turned an agent sharing it (Oh My Pi) off: put back on. */
  tool_before_off?: Partial<Record<InboxAgentId, boolean | null>>;
}

export function inboxAgentsPath(dataDir: string): string {
  return join(inboxDir(dataDir), INBOX_AGENTS_FILE);
}

export function readInboxAgents(dataDir: string): InboxAgentsFile {
  try {
    const parsed = JSON.parse(readFileSync(inboxAgentsPath(dataDir), "utf8")) as Partial<InboxAgentsFile>;
    if (parsed && parsed.v === 1 && parsed.agents && typeof parsed.agents === "object") {
      const agents: InboxAgentsFile["agents"] = {};
      for (const id of INBOX_AGENT_IDS) {
        const record = (parsed.agents as Record<string, unknown>)[id];
        if (record && typeof record === "object" && typeof (record as InboxAgentRecord).state === "string") agents[id] = record as InboxAgentRecord;
      }
      return { ...parsed, v: 1, agents } as InboxAgentsFile;
    }
  } catch {
    // Missing or damaged: start over (nothing in it is the only copy of anything).
  }
  return { v: 1, agents: {} };
}

export function writeInboxAgents(dataDir: string, file: InboxAgentsFile): void {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeAgentFileAtomic(inboxAgentsPath(dataDir), `${JSON.stringify(file, null, 2)}\n`, 0o600);
}

// ---------------------------------------------------------------------------
// The connect step

export interface ConnectOptions {
  dataDir: string;
  /** The stdio entry's argv without `inbox mcp`: `selfCommand()`. An override (inboxMcpCommand) replaces the whole entry. */
  selfCommand: readonly string[];
  environment: AgentEnvironment;
  now?: () => Date;
  agentTimeoutMs?: number;
  totalTimeoutMs?: number;
  /**
   * The caller is going away (the Inbox stops): agent CLIs still running are
   * killed and left for the next run, as at the step's time limit, and
   * nothing is written.
   */
  signal?: AbortSignal;
  /** This Plannotator's version ("dev" when unknown): a failed install is tried again only under another. */
  version?: string;
  /** Internal: the connect step hands an install back (`installing`) to run outside its total limit. */
  installInBackground?: boolean;
  /**
   * A Claude Code session has polled this Inbox since it started (live now or not: a laptop that slept, a session
   * that ended), so the mod loads in the person's Claude Code: its version is then not asked (`claudeCodeTooOld`).
   */
  claudeCodeSeen?: boolean;
  /**
   * Where `claudeCodeTooOld` looks for `claude` and runs its `--version`: the Inbox's own server passes launch's
   * environment (its PATH, the login shell's, Claude's install folders), so it judges the `claude` New message would
   * start. Absent: `environment`.
   */
  claudeCodeVersionEnvironment?: () => AgentEnvironment | Promise<AgentEnvironment>;
  /**
   * `claudeCodeModRefused`'s answer, asked once for a whole read (inbox-claude-code-floor.ts): every reach and note
   * step of that read uses it instead of asking again. Absent: asked where needed.
   */
  claudeCodeTooOld?: string | null;
  /** Agents this run leaves alone (`POST /api/inbox/control/connect`'s `except`): not connected, rewritten or checked. */
  except?: readonly InboxAgentId[];
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return cutText(line, 200);
}

/** A time limit as people read it: "10 s", "1.5 s" (never rounded up to a limit it was not). */
export function formatSeconds(ms: number): string {
  const seconds = Math.floor(ms / 100) / 10;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
}

/**
 * The agent's own command that finishes connecting its tool. With `setting` and `undo`, it turns on a setting of the
 * agent's (Hermes' wake), said once; without them, it installs Plannotator's extension (Oh My Pi), which the person's
 * switch in Settings runs too. `cwd`: the folder it runs in. `timeoutMs`: its own time limit.
 */
interface ToolConnectStep {
  bin: string;
  args: readonly string[];
  done: (e: AgentEnvironment) => boolean;
  setting?: string;
  undo?: string;
  cwd?: string;
  timeoutMs?: number;
  /** An install: the version of what is there now (null: nothing), so a failure is tried again only once that changes. */
  seen?: (e: AgentEnvironment) => string | null;
  /** An install that ran and is still not done: what is actually there. */
  notDone?: (line: string, e: AgentEnvironment) => string;
}

type ToolGrant = { setting: string; undo: string };

type AgentOutcome =
  | { kind: "added"; record: InboxAgentRecord; granted?: ToolGrant }
  | { kind: "already"; record: InboxAgentRecord | null; granted?: ToolGrant }
  | { kind: "foreign"; record: InboxAgentRecord; path: string | null }
  | { kind: "failed"; reason: string; path: string | null }
  | { kind: "manual"; why: string }
  | { kind: "off"; record: InboxAgentRecord }
  | { kind: "installing"; step: ToolConnectStep }
  | { kind: "none" };

/**
 * The stdio entry every connect path writes: the override (PLANNOTATOR_INBOX_MCP_COMMAND, config.inboxMcpCommand)
 * when one is set, else `<this CLI> inbox mcp`.
 */
export function inboxMcpCommand(selfCommand: readonly string[], env: AgentEnvironment["env"]): string[] {
  return resolveInboxMcpCommand(loadConfig(), env)?.command ?? [...selfCommand, "inbox", "mcp"];
}

/**
 * The commands that count as this CLI's entry: its own `inbox mcp`, the override when one is set (an entry written
 * before or after it was set is Plannotator's either way), and what a record says it wrote.
 */
function ourCommands(options: ConnectOptions, record?: InboxAgentRecord): string[][] {
  const commands = [[...options.selfCommand, "inbox", "mcp"]];
  const override = resolveInboxMcpCommand(loadConfig(), options.environment.env);
  if (override) commands.push(override.command);
  if (record?.command) commands.push(record.command);
  return commands;
}

/**
 * Whether the program an entry runs is gone from disk: its first word, or a source checkout's script (`bun|node
 * <script> inbox mcp`), is an absolute path that no longer exists. A bare name (found on PATH) never counts as gone.
 */
function entryProgramGone(argv: readonly string[], platform: NodeJS.Platform): boolean {
  const absolute = platform === "win32" ? win32.isAbsolute : posix.isAbsolute;
  const program = isPlannotatorInboxCommand(argv) && argv.length === 4 ? argv.slice(0, 2) : argv.slice(0, 1);
  return program.some((word) => absolute(word) && !existsSync(word));
}

/**
 * An entry Plannotator wrote whose program no longer exists (the binary moved, a versioned folder cleaned up after an
 * upgrade): the record says Plannotator added it, it still runs exactly the command recorded, and that command's
 * program is gone from disk. An entry that runs another Plannotator still on disk (a second install) is left alone, so
 * two installs never take the entry from each other; one it only found, or one changed by hand, is the person's and is
 * never rewritten. `command`: what this run writes (an entry already running it is not stale); null where the caller
 * has not resolved it yet (`connectOne` checks again with it).
 */
function staleEntry(argv: readonly string[], command: readonly string[] | null, record: InboxAgentRecord | undefined, platform: NodeJS.Platform): boolean {
  if (record?.reach !== "mcp" || record.state !== "added" || !record.command) return false;
  if (!sameArgv(argv, record.command) || (command && sameArgv(argv, command))) return false;
  return entryProgramGone(record.command, platform);
}

/**
 * Connect one agent. `force`: the person's own switch (Settings), which adds
 * the entry whatever the record says; the run itself only reaches agents with
 * no record, and `stale` ones (`staleEntry`: rewritten to this command). Never
 * replaces an entry it did not write.
 */
async function connectOne(spec: AgentSpec, options: ConnectOptions, at: string, stale?: InboxAgentRecord): Promise<AgentOutcome> {
  const e = options.environment;
  const timeoutMs = options.agentTimeoutMs ?? INBOX_CONNECT_AGENT_TIMEOUT_MS;
  const way = await spec.way(e, true);
  // A rewrite goes only through the way its entry was added; otherwise the entry and its record stay as they are.
  if (stale && way.kind !== "cli" && way.kind !== "json") return { kind: "already", record: stale };
  const file = spec.file(e);
  const command = inboxMcpCommand(options.selfCommand, e.env);
  if (way.kind === "none") return { kind: "none" };
  if (way.kind === "manual") return { kind: "manual", why: way.why };
  if (way.kind === "tool") {
    // The env var decides (and locks the switch): nothing to write.
    if (parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined) {
      if (!toolWayOn(way, loadConfig(), e.env as NodeJS.ProcessEnv)) return { kind: "none" };
      if (!way.then || way.then.setting || way.then.done(e)) return { kind: "already", record: null };
    }
    const configured = parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined ? true : configuredInboxTool(loadConfig(), way.host);
    if (configured === false) return { kind: "off", record: { state: "off", reach: "tool", path: null, at } };
    // Oh My Pi with an extension the person keeps (a pin or a local build) whose tool is off there: not connected,
    // said once with why; nothing is installed over it.
    const kept = way.piHost === "oh-my-pi" && configured !== true ? ompKept(e) : null;
    if (kept && !kept.on) return { kind: "manual", why: kept.reason };
    // Oh My Pi's tool is on with nothing configured: nothing to write (the `pi` key would turn Pi's on too).
    if (configured !== true && !way.piHost) {
      saveConfig({ inboxTool: inboxToolWith(loadConfig().inboxTool, { [way.host]: true }) });
      if (configuredInboxTool(loadConfig(), way.host) !== true) {
        return { kind: "failed", reason: "Plannotator's config.json can't be written", path: null };
      }
    }
    const step = way.then && !way.then.done(e) ? way.then : null;
    // An install (Oh My Pi's `omp plugin install`) at an Inbox start runs outside the step's total limit.
    if (step && !step.setting && options.installInBackground) return { kind: "installing", step };
    const unfinished = step ? await finishToolConnect(e, step, options.agentTimeoutMs ?? step.timeoutMs ?? timeoutMs) : null;
    if (unfinished) return { kind: "failed", reason: unfinished, path: null };
    const granted = step?.setting && step.undo ? { granted: { setting: step.setting, undo: step.undo } } : {};
    return configured === true ? { kind: "already", record: { state: "found", reach: "tool", path: null, at }, ...granted } : { kind: "added", record: { state: "added", reach: "tool", path: null, at }, ...granted };
  }
  const before = classify(spec.raw(e) ?? { kind: "absent" }, ourCommands(options, stale), true);
  if (before.kind === "unreadable") {
    return { kind: "failed", reason: `${displayPath(file, e)} can't be read (${before.reason}), so Plannotator left it as it was`, path: file };
  }
  if (before.kind === "ours") {
    if (!staleEntry(before.argv, command, stale, e.platform)) return { kind: "already", record: stale ?? { state: "found", reach: "mcp", path: file, at } };
    // Plannotator's own entry with its earlier command: taken out as uninstall would, then added below with this one.
    const removed = await removeOurMcpEntry(spec.id, options, stale);
    if (removed) return { kind: "failed", reason: removed, path: file };
  }
  if (before.kind === "other") return { kind: "foreign", record: { state: "foreign", reach: "mcp", path: file, at }, path: file };
  if (way.kind === "json") {
    const [cmd, ...args] = command;
    const created = readAgentFile(file!).kind === "missing";
    const result = writeJsonEntry(file!, way.keys, way.entry ? way.entry(command) : { command: cmd!, args }, [command], undefined, way.json);
    if (!result.ok) return { kind: "failed", reason: result.reason.split(e.homeDir).join("~"), path: file };
    return { kind: "added", record: { state: "added", reach: "mcp", path: file, command, at, ...(result.undo ? { undo: result.undo } : {}), ...(created ? { created: true } : {}) } };
  }
  const bin = e.which(way.bin);
  if (!bin) return { kind: "manual", why: `${way.bin} is not on PATH` };
  const ran = await e.run([bin, ...way.add(command)], { timeoutMs });
  if (ran.timedOut) return { kind: "failed", reason: `${way.bin} mcp add did not finish within ${formatSeconds(timeoutMs)}`, path: file };
  if (ran.exitCode !== 0) {
    const why = firstLine(ran.stderr) || firstLine(ran.stdout);
    return { kind: "failed", reason: `${way.bin} mcp add exited with code ${ran.exitCode}${why ? ` (${why})` : ""}`, path: file };
  }
  const after = classify(spec.raw(e) ?? { kind: "absent" }, [command], false);
  if (after.kind !== "ours") {
    return { kind: "failed", reason: `${way.bin} mcp add ran, but ${displayPath(file, e)} does not have the entry`, path: file };
  }
  return { kind: "added", record: { state: "added", reach: "mcp", path: file, command, at } };
}

async function finishToolConnect(e: AgentEnvironment, then: ToolConnectStep, timeoutMs: number): Promise<string | null> {
  const line = [then.bin, ...then.args].join(" ");
  const bin = e.which(then.bin);
  if (!bin) return `${then.bin} is not on PATH, so run ${line} yourself`;
  const ran = await e.run([bin, ...then.args], { timeoutMs, ...(then.cwd ? { cwd: then.cwd } : {}) });
  if (ran.timedOut) return `${line} did not finish within ${formatSeconds(timeoutMs)}`;
  if (ran.exitCode !== 0) {
    const why = firstLine(ran.stderr) || firstLine(ran.stdout);
    return `${line} exited with code ${ran.exitCode}${why ? ` (${why})` : ""}`;
  }
  // An install that exits 0 counts only once the agent's own files show it (Oh My Pi's plugin manifest).
  if (!then.setting && !then.done(e)) return then.notDone ? then.notDone(line, e) : `${line} ran, but the extension is not there`;
  return null;
}

const agentInstalls = new Map<string, Promise<string | null>>();

/** Every background install still running (tests, and an Inbox that waits before it stops). */
export async function agentInstallsSettled(): Promise<void> {
  await Promise.all([...agentInstalls.values()]);
}

/** Run an install as this agent's one running install (Settings' switch and Connect): nothing written here. */
function trackAgentInstall(dataDir: string, id: InboxAgentId, run: () => Promise<string | null>): Promise<string | null> {
  const key = `${dataDir}\0${id}`;
  const job = run().finally(() => agentInstalls.delete(key));
  agentInstalls.set(key, job);
  return job;
}

/** The install running for this agent and data folder, if any. */
function agentInstallRunning(dataDir: string, id: InboxAgentId): Promise<string | null> | undefined {
  return agentInstalls.get(`${dataDir}\0${id}`);
}

/**
 * Run an agent's install (Oh My Pi's `omp plugin install`) off the request path, up to its own time limit and
 * outside the connect step's total, never two at once for one agent. When it ends, its outcome is written: the
 * record and a "restart to load it" line, or the failure, said once and kept per Plannotator version and per what
 * was there, so it is not run again at each start. False: one is already running.
 */
function startAgentInstall(id: InboxAgentId, step: ToolConnectStep, options: ConnectOptions): boolean {
  const key = `${options.dataDir}\0${id}`;
  if (agentInstalls.has(key)) return false;
  const e = options.environment;
  const seenBefore = step.seen?.(e) ?? null;
  const version = options.version ?? "dev";
  const scoped: AgentEnvironment = options.signal ? { ...e, run: (argv, runOptions) => e.run(argv, { ...runOptions, signal: options.signal }) } : e;
  const job = (async (): Promise<string | null> => {
    let reason: string | null;
    try {
      reason = await finishToolConnect(scoped, step, step.timeoutMs ?? INBOX_CONNECT_AGENT_TIMEOUT_MS);
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    // The Inbox stopped: the install was cut off; the next start tries again.
    if (options.signal?.aborted) return reason;
    const at = (options.now ?? (() => new Date()))().toISOString();
    const file = readInboxAgents(options.dataDir);
    const pending = file.last_report && !file.last_report.seen ? file.last_report : null;
    const report: InboxConnectReport & { seen?: boolean } = pending ?? { at, first: false, added: [], already: [], failed: [], foreign: [], manual: [], unfinished: [], claude_code: false };
    if (reason === null) {
      file.agents[id] = { state: "added", reach: "tool", path: null, at };
      if (file.install_failed) delete file.install_failed[id];
      if (file.failures) delete file.failures[id];
      if (!report.added.includes(id)) report.added.push(id);
      report.installed = [...(report.installed ?? []).filter((agent) => agent !== id), id];
      if (!file.first_connected_at) file.first_connected_at = at;
    } else {
      (file.install_failed ??= {})[id] = { version, seen: seenBefore, reason };
      const said = file.failures?.[id] === reason;
      (file.failures ??= {})[id] = reason;
      if (!said) report.failed = [...report.failed.filter((failure) => failure.agent !== id), { agent: id, reason, path: null }];
      if (said && !pending) return reason;
    }
    file.last_report = { ...report, seen: false };
    try {
      writeInboxAgents(options.dataDir, file);
    } catch {
      // Not kept: the next start finds the extension (done) or tries again.
    }
    return reason;
  })().finally(() => agentInstalls.delete(key));
  agentInstalls.set(key, job);
  return true;
}

/**
 * Connect every agent found that has no record yet. Never throws: a failure
 * is reported per agent and tried again at the next run (said again only
 * when its reason changes).
 */
export async function connectInboxAgents(options: ConnectOptions): Promise<InboxConnectReport> {
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const e = options.environment;
  const empty: InboxConnectReport = { at, first: false, added: [], already: [], failed: [], foreign: [], manual: [], unfinished: [], claude_code: false };
  if (inboxConnectDisabled(e.env)) return { ...empty, skipped: "env" };
  if (!agentHomeAllowed(e)) return { ...empty, skipped: "sandbox" };
  const file = readInboxAgents(options.dataDir);
  const report: InboxConnectReport = { ...empty, first: !file.first_connected_at };
  report.claude_code = claudeCodePluginEnabled(e) && claudeCodeInboxToolOn(e);

  const skip = new Set(options.except ?? []);
  const pending = AGENT_SPECS.filter((spec) => spec.id !== "claude-code" && !skip.has(spec.id) && spec.detect(e));
  // Installs already running (a start's, or Settings'): what they write when they end is kept by this run's write.
  const racing = pending.filter((spec) => agentInstallRunning(options.dataDir, spec.id)).map((spec) => spec.id);
  // An agent with a record is never added again by itself; an MCP entry it
  // had is checked (read only) so Settings can say it was removed outside.
  // One Plannotator added that runs its earlier command is rewritten (`staleEntry`).
  const stale = new Set<InboxAgentId>();
  for (const spec of pending) {
    const record = file.agents[spec.id];
    if (!record || record.reach !== "mcp" || (record.state !== "added" && record.state !== "found") || record.removed_outside_at) continue;
    // Read where the entry was written, whatever the environment names now (read only).
    const raw = recordedRaw(spec, e, record);
    const read = raw === null ? null : classify(raw, ourCommands(options, record), true);
    if (read && read.kind !== "ours" && read.kind !== "unreadable") {
      record.removed_outside_at = at;
      continue;
    }
    if (recordedElsewhere(spec, e, record)) {
      // The environment names another file now (`QWEN_HOME` set in one shell, not in another: an accident of how
      // this Inbox was started). Neither file is touched: the entry stays where it was written, said once per pair of
      // places (kept when a run from the other shell matches; cleared when Settings acts), and only the person moves
      // it (Settings → Agents shows it off, "connected in …"; turning it on moves it).
      const path = displayPath(record.path, e);
      const now = displayPath(spec.file(e), e);
      const key = `${path} -> ${now}`;
      if (file.elsewhere_said?.[spec.id] !== key) (report.elsewhere ??= []).push({ agent: spec.id, path, now });
      (file.elsewhere_said ??= {})[spec.id] = key;
      continue;
    }
    // This run's environment names the recorded file: a line from a run elsewhere is not this Inbox's to show.
    if (file.last_report?.elsewhere?.some((moved) => moved.agent === spec.id)) {
      const elsewhere = file.last_report.elsewhere.filter((moved) => moved.agent !== spec.id);
      file.last_report = { ...file.last_report, elsewhere };
    }
    if (read?.kind === "ours" && staleEntry(read.argv, null, record, e.platform)) stale.add(spec.id);
  }
  // An agent connected through MCP before its plugin was installed (Pi before `pi install`), whose plugin's tool is
  // on now: the MCP entry Plannotator added goes, so the agent never carries both. Kept when it cannot be removed.
  for (const spec of pending) {
    const record = file.agents[spec.id];
    if (record?.reach !== "mcp" || record.state !== "added" || record.removed_outside_at) continue;
    const way = await spec.way(e);
    if (way.kind !== "tool" || !toolWayOn(way, loadConfig(), e.env as NodeJS.ProcessEnv)) continue;
    if ((await removeOurMcpEntry(spec.id, options, record)) === null) file.agents[spec.id] = { state: "found", reach: "tool", path: null, at };
  }
  const toConnect = pending.filter((spec) => !file.agents[spec.id] || (stale.has(spec.id) && file.agents[spec.id]!.reach === "mcp"));
  const deadline = options.totalTimeoutMs ?? INBOX_CONNECT_TOTAL_TIMEOUT_MS;
  const results = new Map<InboxAgentId, AgentOutcome>();
  // Every agent CLI this step runs ends with the step: past its time limit, or
  // when the caller goes away, the ones still running are killed, never left
  // behind (a hung CLI in its own process group would otherwise outlive us).
  const runs = new AbortController();
  const scoped: AgentEnvironment = { ...e, run: (argv, runOptions) => e.run(argv, { ...runOptions, signal: runs.signal }) };
  const stepOptions: ConnectOptions = { ...options, environment: scoped, installInBackground: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  await Promise.race([
    Promise.all(
      toConnect.map(async (spec) => {
        let outcome: AgentOutcome;
        try {
          outcome = await connectOne(spec, stepOptions, at, stale.has(spec.id) ? file.agents[spec.id] : undefined);
        } catch (error) {
          outcome = { kind: "failed", reason: error instanceof Error ? error.message : String(error), path: spec.file(e) };
        }
        if (!runs.signal.aborted) results.set(spec.id, outcome);
      }),
    ),
    new Promise<void>((done) => {
      timer = setTimeout(done, deadline);
      onAbort = () => done();
      if (options.signal?.aborted) done();
      else options.signal?.addEventListener("abort", onAbort, { once: true });
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  // What finished in time; the rest is unfinished, and its CLIs are stopped now.
  const settled = new Map(results);
  runs.abort();
  if (options.signal?.aborted) return { ...report, unfinished: toConnect.filter((spec) => !settled.has(spec.id)).map((spec) => spec.id) };

  const failures = { ...(file.failures ?? {}) };
  const manualSaid = { ...(file.manual_said ?? {}) };
  /** Installs started once this run's records are written, so their own write comes after. */
  const installs: { id: InboxAgentId; step: ToolConnectStep }[] = [];
  for (const spec of toConnect) {
    const outcome = settled.get(spec.id);
    // A rewrite that took the old entry out but did not add the new one: forgotten, so the next run adds it again.
    if (stale.has(spec.id) && outcome?.kind !== "added" && classify(spec.raw(e) ?? { kind: "absent" }, [], false).kind === "absent") delete file.agents[spec.id];
    if (!outcome) {
      report.unfinished.push(spec.id);
      continue;
    }
    if (outcome.kind !== "failed") delete failures[spec.id];
    if (outcome.kind !== "manual") delete manualSaid[spec.id];
    switch (outcome.kind) {
      case "added":
        (stale.has(spec.id) ? (report.updated ??= []) : report.added).push(spec.id);
        file.agents[spec.id] = outcome.record;
        if (outcome.granted) (report.granted ??= []).push({ agent: spec.id, ...outcome.granted });
        break;
      case "already":
        report.already.push(spec.id);
        if (outcome.record) file.agents[spec.id] = outcome.record;
        if (outcome.granted) (report.granted ??= []).push({ agent: spec.id, ...outcome.granted });
        break;
      case "foreign":
        report.foreign.push({ agent: spec.id, path: displayPath(outcome.path, e) });
        file.agents[spec.id] = outcome.record;
        break;
      case "off":
        file.agents[spec.id] = outcome.record;
        break;
      case "installing": {
        // Not again under the same Plannotator with the same extension there, after it failed; never two at once.
        const failed = file.install_failed?.[spec.id];
        const version = options.version ?? "dev";
        const seen = outcome.step.seen?.(e) ?? null;
        if (failed && failed.version === version && failed.seen === seen) break;
        // Running now, or one that ended while this run waited for the others (it wrote its own outcome).
        if (agentInstallRunning(options.dataDir, spec.id) || outcome.step.done(e)) {
          if (!racing.includes(spec.id)) racing.push(spec.id);
          break;
        }
        installs.push({ id: spec.id, step: outcome.step });
        (report.installing ??= []).push(spec.id);
        break;
      }
      case "failed":
        // A lasting failure is said once; tried again every run.
        if (failures[spec.id] !== outcome.reason) report.failed.push({ agent: spec.id, reason: outcome.reason, path: displayPath(outcome.path, e) });
        failures[spec.id] = outcome.reason;
        break;
      case "manual":
        report.manual.push(spec.id);
        // Why only a person can connect it (Pi before 0.99, no CLI on PATH): said once.
        if (manualSaid[spec.id] !== outcome.why) (report.manual_why ??= []).push({ agent: spec.id, why: outcome.why });
        manualSaid[spec.id] = outcome.why;
        break;
      case "none":
        break;
    }
  }
  file.failures = failures;
  file.manual_said = manualSaid;
  for (const spec of pending) {
    if (toConnect.includes(spec)) continue;
    const record = file.agents[spec.id];
    if (record && (record.state === "added" || record.state === "found") && !record.removed_outside_at) report.already.push(spec.id);
  }
  // Qwen Code connected: Plannotator registers itself as its trusted sender, so the person's replies go into its
  // running sessions (inbox-qwen-trust.ts; the owner's answer, 2026-10-27). A token already held is kept.
  const qwen = file.agents.qwen;
  const qwenConnected = qwen?.reach === "mcp" && (qwen.state === "added" || qwen.state === "found") && !qwen.removed_outside_at;
  // Connected in another Qwen home than this run's (`QWEN_HOME` differs): the grant stays with the entry, in the
  // home it was minted in; it moves only with the entry, when the person turns Qwen Code on in Settings.
  const qwenElsewhere = qwenConnected && recordedElsewhere(agentSpec("qwen"), e, qwen);
  if (skip.has("qwen")) {
    // Left alone by this run (`except`): its trusted sender too.
  } else if (INBOX_QWEN_TRUST_ON_CONNECT && qwenConnected && !qwenElsewhere) {
    const trust = await ensureQwenTrust(options.dataDir, e, { ...(options.signal ? { signal: options.signal } : {}), now }).catch(
      (error: unknown): QwenTrustOutcome => ({ kind: "failed", reason: error instanceof Error ? error.message : String(error) }),
    );
    if (options.signal?.aborted) return report;
    if (trust.kind === "added") (report.trusted ??= []).push("qwen");
    if (trust.kind === "failed" && !trust.repeated) (report.trust_failed ??= []).push({ agent: "qwen", reason: trust.reason });
    // Revoked in Qwen (seen now, or by the wake when Qwen stopped confirming): said once.
    if (trust.kind === "revoked_outside" && trust.first) (report.trust_failed ??= []).push({ agent: "qwen", reason: QWEN_TRUST_REVOKED_REASON });
  } else if (!qwenConnected) {
    // Not connected (turned off): a grant the switch could not revoke is tried again; its token is no longer used.
    const retry = await retryQwenRevoke(options.dataDir, e, options.signal).catch(() => null);
    if (options.signal?.aborted) return report;
    if (retry?.kind === "failed" && !retry.repeated) (report.trust_failed ??= []).push({ agent: "qwen", reason: retry.reason });
  }
  // Antigravity's hooks follow its connection at every run (inbox-antigravity-hooks.ts): in while it is connected, out once it is not.
  if (!skip.has("antigravity") && agentSpec("antigravity").detect(e)) syncAntigravityHooks(file.agents.antigravity, options);
  // An install that ended while this run worked wrote its outcome (the record, its "Installed…" line or its failure):
  // read again and kept, never written over.
  if (racing.length > 0) {
    const fresh = readInboxAgents(options.dataDir);
    const theirs = fresh.last_report && !fresh.last_report.seen ? fresh.last_report : null;
    for (const id of racing) {
      if (fresh.agents[id]) file.agents[id] = fresh.agents[id];
      const failedNow = fresh.install_failed?.[id];
      if (failedNow) (file.install_failed ??= {})[id] = failedNow;
      else if (file.install_failed) delete file.install_failed[id];
      if (fresh.failures?.[id]) (file.failures ??= {})[id] = fresh.failures[id];
      if (theirs?.installed?.includes(id)) {
        report.installed = [...(report.installed ?? []).filter((agent) => agent !== id), id];
        if (!report.added.includes(id)) report.added.push(id);
        report.already = report.already.filter((agent) => agent !== id);
      }
      const failure = theirs?.failed.find((failed) => failed.agent === id);
      if (failure && !report.failed.some((failed) => failed.agent === id)) report.failed.push(failure);
    }
  }
  if (report.added.length > 0 && !file.first_connected_at) file.first_connected_at = at;
  const news =
    report.added.length > 0 ||
    report.failed.length > 0 ||
    report.foreign.length > 0 ||
    (report.elsewhere?.length ?? 0) > 0 ||
    (report.trusted?.length ?? 0) > 0 ||
    (report.granted?.length ?? 0) > 0 ||
    (report.installed?.length ?? 0) > 0 ||
    (report.trust_failed?.length ?? 0) > 0;
  file.last_report = news ? { ...report, seen: false } : file.last_report;
  try {
    writeInboxAgents(options.dataDir, file);
  } catch {
    // The records could not be kept: this run's adds are found again next time ("found").
  }
  // Said as installing only when this run's install started (Settings' switch may own the one running now).
  for (const install of installs) {
    if (!startAgentInstall(install.id, install.step, options)) report.installing = (report.installing ?? []).filter((id) => id !== install.id);
  }
  if (report.installing?.length === 0) delete report.installing;
  return report;
}

/**
 * The terminal's lines for a run (stderr; stdout is unchanged). Nothing when
 * nothing changed.
 */
export function formatConnectReport(report: InboxConnectReport): string[] {
  if (report.skipped) return [];
  const lines: string[] = [];
  if (report.added.length > 0) {
    if (report.first) {
      const claude = report.claude_code ? " (Claude Code was already on)" : "";
      lines.push(`Connected ${inboxAgentList(report.added)} to the Inbox${claude}.`);
    } else {
      lines.push(`Connected ${inboxAgentList(report.added)} to the Inbox (new on this computer).`);
    }
    if (report.added.includes("claude-app")) lines.push("Restart the Claude app to use it there.");
    if (report.added.includes("antigravity")) lines.push("Restart the Antigravity App or IDE to use it there; a new agy session has it at once.");
  }
  if (report.trusted?.length) {
    lines.push(
      `Plannotator can now send your replies straight into any running ${inboxAgentList(report.trusted)} session, without it asking you first (Plannotator is its trusted sender). Turning it off in Settings → Agents, or plannotator uninstall, removes that.`,
    );
  }
  for (const grant of report.granted ?? []) lines.push(inboxGrantText(grant));
  for (const agent of report.installed ?? []) lines.push(inboxInstalledText(agent));
  for (const agent of report.installing ?? []) lines.push(inboxInstallingText(agent));
  for (const failure of report.trust_failed ?? []) {
    lines.push(`${INBOX_AGENT_LABELS[failure.agent]} won't get your replies by itself: ${failure.reason}. Plannotator tries again at the next plannotator inbox.`);
  }
  for (const failure of report.failed) {
    lines.push(`Couldn't connect ${INBOX_AGENT_LABELS[failure.agent]}: ${failure.reason}. Plannotator tries again at the next plannotator inbox.`);
  }
  for (const manual of report.manual_why ?? []) {
    lines.push(`${INBOX_AGENT_LABELS[manual.agent]} needs connecting by hand: ${manual.why}.`);
  }
  for (const foreign of report.foreign) {
    lines.push(`${INBOX_AGENT_LABELS[foreign.agent]} has its own ${INBOX_MCP_SERVER_NAME} entry${foreign.path ? ` in ${foreign.path}` : ""}; left alone.`);
  }
  for (const moved of report.elsewhere ?? []) lines.push(inboxElsewhereText(moved));
  if (report.updated?.length) lines.push(`The ${INBOX_MCP_SERVER_NAME} entry Plannotator added for ${inboxAgentList(report.updated)} now runs this Plannotator.`);
  if (report.added.length > 0 && report.first) {
    lines.push(`Agents use it from their next session. ${INBOX_CONNECT_ENV}=0 skips this step; plannotator uninstall removes what it added.`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Removal (plannotator uninstall)

export interface RemovalPlanItem {
  agent: InboxAgentId;
  /** What the dry run and the result say. */
  describe: string;
  /** Perform it; returns an error reason, or null. */
  apply: () => Promise<string | null>;
  /** An entry a move left in another file (the record's `strays`): its path. Not the agent's own entry. */
  stray?: string;
}

export interface RemovalPlan {
  items: RemovalPlanItem[];
  /** Entries left with a reason: one Plannotator added that runs something else now, or one no record says it added. */
  skipped: string[];
  /** The agents whose own entry `skipped` names. */
  named: InboxAgentId[];
}

/** How the person removes an agent's `plannotator-inbox` entry themselves. */
export function inboxEntryRemovalHint(id: InboxAgentId): string {
  // Claude Code's user scope is in ~/.claude.json, which Claude Code rewrites while it runs.
  if (id === "claude-code") return `run \`claude mcp remove ${NAME} -s user\``;
  const remove = agentSpec(id).remove;
  return jsonFileFor(id) ? "delete that entry by hand" : remove ? `run \`${remove.bin} ${remove.args.join(" ")}\`` : "remove it in the agent's settings";
}

/**
 * What uninstall removes: only entries Plannotator ADDED (recorded in
 * agents.json) and that still run the command it wrote. An entry it merely
 * found (the person added it) is left. An entry with no record at all
 * (agents.json lost, or never written) is left too, even when it runs exactly
 * `ourCommand` (this binary's `inbox mcp`), because the person may have
 * added that by hand; it is named in `skipped` with how to remove it. Pi's
 * and OpenCode's `inboxTool` live in config.json, which a plain uninstall
 * keeps and --purge removes.
 */
export function planInboxAgentRemoval(dataDir: string, e: AgentEnvironment, ourCommand: readonly string[]): RemovalPlan {
  const file = readInboxAgents(dataDir);
  const items: RemovalPlanItem[] = [];
  /** After every agent's own entry, so a caller looking for an agent's item finds that one first. */
  const strays: RemovalPlanItem[] = [];
  const skipped: string[] = [];
  const named: InboxAgentId[] = [];
  if (!agentHomeAllowed(e)) return { items, skipped, named };
  for (const spec of AGENT_SPECS) {
    const record = file.agents[spec.id];
    const label = INBOX_AGENT_LABELS[spec.id];
    // Entries a move left in another file (its new one could not be taken back out): removed too, that entry only,
    // whatever the record says of the agent's own entry now (turned off since, say).
    const strayJson = jsonFileFor(spec.id);
    for (const stray of strayJson ? (record?.strays ?? []) : []) {
      // Checked as the agent's own entry is: one gone is nothing to do, one the person replaced is theirs (named
      // once, then no longer recorded); one that can't be read is tried, so the reason is said.
      const strayOurs = stray.command ? [stray.command] : record?.command ? [record.command] : [];
      const strayFile = jsonFileFor(spec.id, stray.path)!;
      const strayRead = classify(rawJsonEntry(stray.path, strayFile.keys, strayFile.rules.comments === true), strayOurs, false);
      if (strayRead.kind === "absent") continue;
      if (strayRead.kind === "other") {
        skipped.push(`${label}'s "${NAME}" in ${displayPath(stray.path, e)} now runs something else (changed by hand), so it is yours`);
        continue;
      }
      strays.push({
        agent: spec.id,
        stray: stray.path,
        describe: `MCP server ${NAME} from ${label} (${displayPath(stray.path, e)}, that entry only)`,
        apply: async () => {
          const result = writeJsonEntry(stray.path, strayFile.keys, undefined, strayOurs, stray.undo, strayFile.rules);
          if (result.ok && stray.created) deleteIfOnlyOurs(stray.path, strayFile.keys, strayFile.rules.seed);
          return result.ok ? null : result.reason;
        },
      });
    }
    if (record && (record.reach !== "mcp" || record.state !== "added")) continue;
    // A recorded entry is removed where it was written, whatever the environment names now.
    const raw = record ? recordedRaw(spec, e, record) : spec.raw(e);
    if (!record) {
      // No record says Plannotator added it: never removed, only named when it runs this binary.
      const unrecorded = raw === null ? null : classify(raw, [[...ourCommand]], false);
      if (unrecorded?.kind === "ours") {
        const at = displayPath(spec.file(e), e);
        skipped.push(`${label}'s "${NAME}"${at ? ` in ${at}` : ""} runs this Plannotator, but no record says Plannotator added it, so it may be yours (to remove it, ${inboxEntryRemovalHint(spec.id)})`);
        named.push(spec.id);
      }
      continue;
    }
    const ours = record.command ? [record.command] : [];
    const read = raw === null ? null : classify(raw, ours, false);
    if (read?.kind === "other") {
      skipped.push(`${label}'s "${NAME}" now runs something else (changed by hand), so it is yours`);
      named.push(spec.id);
      continue;
    }
    if (read && read.kind !== "ours") continue;
    const path = recordedFile(spec, e, record) ?? record.path ?? null;
    const shown = displayPath(path, e);
    const json = jsonFileFor(spec.id, path);
    if (json && path) {
      items.push({
        agent: spec.id,
        describe: `MCP server ${NAME} from ${label} (${shown}, that entry only)`,
        apply: async () => {
          const result = writeJsonEntry(path, json.keys, undefined, ours, record.undo, json.rules);
          if (result.ok && record.created) deleteIfOnlyOurs(path, json.keys, json.rules.seed);
          return result.ok ? null : result.reason;
        },
      });
      continue;
    }
    const remove = spec.remove;
    if (!remove) continue;
    const bin = e.which(remove.bin);
    if (!bin) {
      skipped.push(`${label}'s "${NAME}"${shown ? ` in ${shown}` : ""}: ${remove.bin} is not on PATH; run \`${remove.bin} ${remove.args.join(" ")}\``);
      named.push(spec.id);
      continue;
    }
    items.push({
      agent: spec.id,
      describe: `MCP server ${NAME} from ${label} (${remove.bin} ${remove.args.join(" ")})`,
      apply: async () => {
        const ran = await e.run([bin, ...remove.args], { timeoutMs: INBOX_CONNECT_AGENT_TIMEOUT_MS });
        if (ran.timedOut) return `${remove.bin} mcp remove did not finish`;
        if (ran.exitCode !== 0) return `${remove.bin} mcp remove exited with code ${ran.exitCode}`;
        return null;
      },
    });
  }
  return { items: [...items, ...strays], skipped, named };
}

/** The agents whose JSON file Plannotator edits itself: where their entry is and how the file is edited. */
function jsonFileFor(id: InboxAgentId, path: string | null = null): { keys: readonly string[]; rules: JsonFileRules } | null {
  if (id === "qwen") return { keys: ["mcpServers"], rules: QWEN_SETTINGS_RULES };
  if (id === "muse") return { keys: museKeys(path), rules: MUSE_SETTINGS_RULES };
  return id === "cursor" || id === "kiro" || id === "claude-app" || id === "antigravity" ? { keys: ["mcpServers"], rules: {} } : null;
}

/**
 * The file an agent's recorded entry is in. For an agent whose JSON file
 * Plannotator edits itself, the file the record names: the place it may move
 * with the environment (`QWEN_HOME` set in one shell and not in another), and
 * the entry is where it was written. Otherwise the file the environment names.
 */
function recordedFile(spec: AgentSpec, e: AgentEnvironment, record: InboxAgentRecord | undefined): string | null {
  const recorded = record?.reach === "mcp" && (record.state === "added" || record.state === "found") ? record.path : null;
  return jsonFileFor(spec.id) && recorded ? recorded : spec.file(e);
}

/** The recorded entry's raw value (`recordedFile`), read only. */
function recordedRaw(spec: AgentSpec, e: AgentEnvironment, record: InboxAgentRecord | undefined): RawEntry | null {
  const path = recordedFile(spec, e, record);
  const json = jsonFileFor(spec.id, path);
  if (!json || !path || path === spec.file(e)) return spec.raw(e);
  return rawJsonEntry(path, json.keys, json.rules.comments === true);
}

/** Whether the environment now names another file than the one the agent's recorded entry is in. */
function recordedElsewhere(spec: AgentSpec, e: AgentEnvironment, record: InboxAgentRecord | undefined): boolean {
  const recorded = recordedFile(spec, e, record);
  const now = spec.file(e);
  return recorded !== null && now !== null && !samePlace(recorded, now);
}

// ---------------------------------------------------------------------------
// Settings → Agents: one agent's reach, and the person's switch

export interface InboxAgentReachState {
  /** tool: Plannotator's plugin/extension (`inboxTool`); mcp: a plannotator-inbox entry; manual: only a person can add it; none: nothing to switch. */
  kind: "tool" | "mcp" | "manual" | "none";
  on: boolean;
  state: "connected" | "off" | "removed" | "foreign" | "not_connected" | "manual" | "unreadable" | "elsewhere";
  /** Where the entry is (`~` for home). */
  path: string | null;
  /** PLANNOTATOR_INBOX_TOOL decides the tool switch. */
  locked: boolean;
  /** Why it is unreadable or left to the person. */
  reason: string | null;
}

/**
 * Claude Code's user-scope MCP entry (`claude mcp add --scope user`), in
 * `.claude.json`: `$CLAUDE_CONFIG_DIR/.claude.json` when that is set, else
 * `~/.claude.json`. Read only, never written: Claude Code is connected through
 * its plugin, and this only says that one added by hand already reaches the Inbox.
 */
export function claudeCodeMcpPath(e: AgentEnvironment): string {
  return join(envDir(e, "CLAUDE_CONFIG_DIR") ?? e.homeDir, ".claude.json");
}

export function claudeCodeMcpEntry(e: AgentEnvironment, ours: readonly (readonly string[])[], read: RawReadOptions = { maxBytes: CLAUDE_JSON_MAX_BYTES }): InboxEntryRead {
  // .claude.json holds Claude Code's per-project history and often passes 1 MiB; this read only looks.
  return classify(rawJsonEntry(claudeCodeMcpPath(e), ["mcpServers"], false, read), ours, true);
}

/** Claude Code reaches the Inbox through Plannotator's plugin (its mod registers the tool); without the plugin only a person can connect it. */
function claudeCodeWay(e: AgentEnvironment): ConnectWay {
  return claudeCodePluginEnabled(e) ? { kind: "tool", host: "claude-code" } : { kind: "manual", why: "install Plannotator's Claude Code plugin" };
}

/** Whether Plannotator's own connection is installed for one of its three hosts (null for every other agent). */
export function inboxPluginInstalled(id: InboxAgentId, e: AgentEnvironment): boolean | null {
  if (id === "claude-code") return claudeCodePluginEnabled(e);
  if (id === "pi") return piExtensionInstalled(e);
  if (id === "opencode") return openCodePluginInstalled(e);
  return null;
}

/**
 * What `GET /api/inbox/agents` says about Plannotator's own connection on one
 * of its three hosts (null for every other agent): installed; `disabled`, the
 * Claude Code plugin is installed and turned off by name (the person's
 * choice); `generation`, the OpenCode on PATH (`opencode2` is OpenCode 2,
 * which also ships as `opencode`; `opencode` alone is OpenCode 1), so the
 * first-run screen shows the plugin line that version reads.
 */
export function inboxPluginStatus(id: InboxAgentId, e: AgentEnvironment): { installed: boolean; disabled?: boolean; managed?: boolean; generation?: "1" | "2" } | null {
  const installed = inboxPluginInstalled(id, e);
  if (installed === null) return null;
  if (id === "claude-code" && !installed) {
    const status = claudeCodePluginStatus(e);
    if (status.state === "disabled") return status.managed ? { installed, disabled: true, managed: true } : { installed, disabled: true };
  }
  if (id === "opencode") {
    const generation = openCodeGeneration(e);
    return generation ? { installed, generation } : { installed };
  }
  return { installed };
}

/** How one agent reaches the Inbox now (read only; may ask a CLI its version). */
export async function inboxAgentReach(id: InboxAgentId, options: ConnectOptions): Promise<InboxAgentReachState> {
  const e = options.environment;
  const spec = agentSpec(id);
  const way: ConnectWay = id === "claude-code" ? claudeCodeWay(e) : await spec.way(e);
  const file = readInboxAgents(options.dataDir);
  const record = file.agents[id];
  // Where its recorded entry is (`QWEN_HOME` may name another file now): that is what Settings shows and switches.
  const path = displayPath(recordedFile(spec, e, record), e);
  // Claude Code too old to load the plugin's mod (asked only where the plugin would otherwise give it the tool).
  const tooOld = id === "claude-code" ? await claudeCodeModRefused(options) : null;
  // Claude Code connected by hand through MCP, where the plugin gives it no tool (not installed, disabled, its mod off, or
  // a Claude Code too old for the mod): it reaches the Inbox (without the wake). Checked before the agent is called off.
  if (id === "claude-code" && (way.kind === "manual" || !claudeCodeModOn(e) || tooOld) && claudeCodeMcpEntry(e, ourCommands(options, record)).kind === "ours") {
    return { kind: "mcp", on: true, state: "connected", path: displayPath(claudeCodeMcpPath(e), e), locked: false, reason: null };
  }
  // Connected in another file than the environment names (`QWEN_HOME` differs): off here, the switch moves it.
  if (record && recordedElsewhere(spec, e, record)) {
    const raw = recordedRaw(spec, e, record);
    if (raw && classify(raw, ourCommands(options, record), true).kind === "ours") return { kind: "mcp", on: false, state: "elsewhere", path, locked: false, reason: null };
  }
  if (way.kind === "tool") {
    const locked = parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined;
    // Claude Code's tool comes from the plugin's mod: with the mod off it has none, whatever inboxTool says.
    const modOff = way.host === "claude-code" && !claudeCodeModOn(e);
    // A Claude Code too old to load the mod's module has none either, and nothing here can turn it on: not connected, and why.
    if (tooOld) return { kind: "tool", on: false, state: "not_connected", path: null, locked, reason: claudeCodeTooOldReason(tooOld) };
    // Oh My Pi without Plannotator's extension (or with one too old to have the tool on): not connected yet; turning
    // it on installs it. One the person turned off by name stays off.
    if (way.then && !way.then.setting && configuredInboxTool(loadConfig(), way.host) !== false && toolWayOn(way, loadConfig(), e.env as NodeJS.ProcessEnv) !== false) {
      return { kind: "tool", on: false, state: "not_connected", path: null, locked: false, reason: `Turning this on runs ${[way.then.bin, ...way.then.args].join(" ")}.` };
    }
    // Oh My Pi with an extension the person pinned before the OMP default, or a local build without it: off unless
    // turned on by name or by env. A local build is said either way.
    const kept = way.piHost === "oh-my-pi" ? ompKept(e) : null;
    if (kept && !kept.on && configuredInboxTool(loadConfig(), way.host) !== true && parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== true) {
      return { kind: "tool", on: false, state: "off", path: null, locked, reason: kept.reason };
    }
    const on = !modOff && toolWayOn(way, loadConfig(), e.env as NodeJS.ProcessEnv) && (!way.then || way.then.setting !== undefined || way.then.done(e));
    return { kind: "tool", on, state: on ? "connected" : "off", path: null, locked, reason: modOff ? CLAUDE_CODE_MOD_OFF_REASON : (kept?.reason ?? null) };
  }
  if (way.kind === "manual") return { kind: "manual", on: false, state: "manual", path, locked: false, reason: way.why };
  if (way.kind === "none") return { kind: "none", on: false, state: "manual", path, locked: false, reason: null };
  const raw = recordedRaw(spec, e, record);
  const read = raw === null ? null : classify(raw, ourCommands(options, record), true);
  if (read?.kind === "ours") return { kind: "mcp", on: true, state: "connected", path, locked: false, reason: null };
  if (read?.kind === "other") return { kind: "mcp", on: false, state: "foreign", path, locked: false, reason: null };
  if (read?.kind === "unreadable") return { kind: "mcp", on: false, state: "unreadable", path, locked: false, reason: read.reason };
  if (read === null && record && (record.state === "added" || record.state === "found")) {
    return { kind: "mcp", on: true, state: "connected", path, locked: false, reason: null };
  }
  if (record?.state === "off") return { kind: "mcp", on: false, state: "off", path, locked: false, reason: null };
  if (record && (record.state === "added" || record.state === "found")) return { kind: "mcp", on: false, state: "removed", path, locked: false, reason: null };
  return { kind: "mcp", on: false, state: "not_connected", path, locked: false, reason: file.failures?.[id] ?? null };
}

/** Take a host's `inboxTool` key out of config.json, so its default decides again. Returns an error reason, or null. */
function clearInboxTool(host: InboxToolHost, e: AgentEnvironment): string | null {
  if (parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined) return "PLANNOTATOR_INBOX_TOOL decides this";
  const next = inboxToolWith(loadConfig().inboxTool, {});
  delete next[host];
  saveConfig({ inboxTool: next });
  return configuredInboxTool(loadConfig(), host) === undefined ? null : "Plannotator's config.json can't be written";
}

/** Turn a host's `plannotator_inbox` tool on or off in config.json (the old Settings switch). Returns an error reason, or null. */
export function setInboxTool(host: InboxToolHost, on: boolean, e: AgentEnvironment): string | null {
  if (parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined) return "PLANNOTATOR_INBOX_TOOL decides this";
  saveConfig({ inboxTool: inboxToolWith(loadConfig().inboxTool, { [host]: on }) });
  return configuredInboxTool(loadConfig(), host) === on ? null : "Plannotator's config.json can't be written";
}

/**
 * The person's switch in Settings: on adds the entry (or turns the tool on)
 * whatever the record says; off removes Plannotator's entry (never one that
 * runs something else) and records `off`, so no later run adds it back. On
 * success the agent's failure leaves the last report, so the note dialog's
 * band stops naming it. Returns an error reason, or null.
 */
/** Why Claude Code has no Inbox tool with its plugin installed. */
export const CLAUDE_CODE_MOD_OFF_REASON = "Plannotator's Claude Code mod is off (PLANNOTATOR_CLAUDE_MOD or claudeCodeMod), so Claude Code has no Inbox tool";

/** Why Claude Code has no Inbox tool with its plugin installed and the mod on: the `claude` on PATH is too old (Settings → Agents). */
export function claudeCodeTooOldReason(version: string): string {
  return `Claude Code ${version} is too old for Plannotator's plugin. Update Claude Code to ${CLAUDE_CODE_MOD_MIN_VERSION} or newer.`;
}

type ClaudeCodeFloorOptions = Pick<ConnectOptions, "environment" | "claudeCodeSeen" | "claudeCodeVersionEnvironment" | "claudeCodeTooOld">;

/**
 * `claudeCodeTooOld`'s answers by program and environment (`versionAnswerKey`), each kept a minute whatever it was:
 * a `claude` that hangs or fails is unknown for that minute, not run again on every read. A changed program (an
 * update) is a new key, asked at once.
 */
const claudeFloorAnswers = new Map<string, { at: number; answer: Promise<string | null> }>();

/**
 * The version of the `claude` New message would start (`claudeCodeVersionEnvironment`, else `environment`) when it
 * is older than the mod's floor (CLAUDE_CODE_MOD_MIN_VERSION), which has no hooks modules, so Claude Code has no
 * Inbox tool and no reply wake; else null: no `claude`, no readable Claude Code version (a timeout, a failure, another
 * program named `claude`), new enough, or a Claude Code session has polled this Inbox since it started
 * (`claudeCodeSeen`: the mod loads in the person's Claude Code, so the one found here is not the whole story).
 */
export async function claudeCodeTooOld(options: ClaudeCodeFloorOptions): Promise<string | null> {
  if (options.claudeCodeSeen) return null;
  const e = (await options.claudeCodeVersionEnvironment?.()) ?? options.environment;
  const path = e.which("claude");
  if (!path) return null;
  const key = versionAnswerKey(e, path);
  const at = Date.now();
  for (const [old, value] of claudeFloorAnswers) if (at - value.at > VERSION_ANSWER_TTL_MS) claudeFloorAnswers.delete(old);
  const kept = claudeFloorAnswers.get(key);
  if (kept) return kept.answer;
  const answer = agentVersionRun(e, path, { timeoutMs: 5_000 }).then(
    (ran) => {
      if (ran.timedOut || ran.exitCode !== 0) return null;
      const line = ran.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
      return claudeCodeTooOldForMod(line) ? /^(\d+\.\d+\.\d+)/.exec(line)![1]! : null;
    },
    () => null,
  );
  claudeFloorAnswers.set(key, { at, answer });
  return answer;
}

/**
 * `claudeCodeTooOld`, asked only where the plugin would otherwise give Claude Code its Inbox tool (the plugin enabled
 * and its mod on), so reading the agents runs no `claude` otherwise. A read that asked already
 * (`claudeCodeTooOld` in the options) is answered from that.
 */
export async function claudeCodeModRefused(options: ClaudeCodeFloorOptions): Promise<string | null> {
  if (options.claudeCodeTooOld !== undefined) return options.claudeCodeTooOld;
  const e = options.environment;
  if (!claudeCodePluginEnabled(e) || !claudeCodeModOn(e)) return null;
  return claudeCodeTooOld(options);
}

/**
 * Remove the MCP entry Plannotator recorded adding for an agent whose own
 * plugin now gives it the Inbox tool (Pi after `pi install`), so it never
 * carries both. Only an entry the record says Plannotator added and that still
 * runs its command. Returns an error reason, or null (removed, or nothing to remove).
 */
async function removeOurMcpEntry(id: InboxAgentId, options: ConnectOptions, record: InboxAgentRecord | undefined): Promise<string | null> {
  if (record?.reach !== "mcp" || record.state !== "added") return null;
  const item = planInboxAgentRemoval(options.dataDir, options.environment, ourCommands(options, record)[0]!).items.find((candidate) => candidate.agent === id && !candidate.stray);
  return item ? item.apply() : null;
}

/**
 * Once the entry is added where the environment names now (the person turned
 * the agent on in Settings): take the one Plannotator added out of the file
 * its record names (that entry only). A found entry is the person's and stays;
 * one gone or changed by hand is left too. Returns an error reason (the old
 * file cannot be read or written: the caller takes the new entry back out), or null.
 */
async function moveRecordedEntry(spec: AgentSpec, options: ConnectOptions, record: InboxAgentRecord): Promise<string | null> {
  if (record.reach !== "mcp" || record.state !== "added") return null;
  const raw = recordedRaw(spec, options.environment, record);
  if (raw?.kind === "unreadable") return `${displayPath(record.path, options.environment)} can't be read (${raw.reason})`;
  return removeOurMcpEntry(spec.id, options, record);
}

/**
 * The record once Settings turned an agent on: entries a move left elsewhere
 * (`strays`) stay recorded, so uninstall still removes them. A stray where it
 * connects now is the entry it found there: Plannotator's, recorded as added.
 */
function keepStrays(previous: InboxAgentRecord | undefined, next: InboxAgentRecord): InboxAgentRecord {
  const strays = previous?.strays ?? [];
  const here = next.reach === "mcp" && next.state === "found" && next.path ? strays.find((stray) => samePlace(stray.path, next.path!)) : undefined;
  const record: InboxAgentRecord = here
    ? { ...next, state: "added", ...(here.command ? { command: here.command } : {}), ...(here.undo ? { undo: here.undo } : {}), ...(here.created ? { created: true } : {}) }
    : next;
  const rest = strays.filter((stray) => stray !== here);
  return rest.length > 0 ? { ...record, strays: rest } : record;
}

let beforeMoveRollback: (() => void) | null = null;
/** Tests only: runs just before a move takes its new entry back out, so a test can make that fail. */
export function setMoveRollbackHookForTests(hook: (() => void) | null): void {
  beforeMoveRollback = hook;
}

/**
 * Pi's own switch wrote `inboxTool.pi` (Settings' inbox_tool route): forget what Oh My Pi's off remembered, so turning
 * OMP on again never puts back a value the person has changed since.
 */
export function forgetOmpToolBeforeOff(dataDir: string): void {
  const file = readInboxAgents(dataDir);
  if (file.tool_before_off?.["oh-my-pi"] === undefined) return;
  delete file.tool_before_off["oh-my-pi"];
  try {
    writeInboxAgents(dataDir, file);
  } catch {
    // Not kept: OMP's on then restores the remembered value, as before.
  }
}

export async function setInboxAgentReach(id: InboxAgentId, on: boolean, options: ConnectOptions): Promise<string | null> {
  /** Said once the switch is done: the switch held, and something beside it did not (Qwen Code's trusted sender). */
  let notice: string | null = null;
  const e = options.environment;
  if (!agentHomeAllowed(e)) return "not in a test's scratch home";
  const at = (options.now ?? (() => new Date()))().toISOString();
  const spec = agentSpec(id);
  const way: ConnectWay = id === "claude-code" ? claudeCodeWay(e) : await spec.way(e, true);
  const file = readInboxAgents(options.dataDir);
  let strayProblem: string | null = null;
  // The person acted: the "connected elsewhere" line is said again only for a new pair of places.
  if (file.elsewhere_said?.[id]) delete file.elsewhere_said[id];
  const there = file.agents[id] && recordedElsewhere(spec, e, file.agents[id]) ? displayPath(file.agents[id]!.path, e) : null;
  if (way.kind === "manual") return `${INBOX_AGENT_LABELS[id]} is connected by hand: ${way.why}${there ? `, so it stays connected in ${there}` : ""}`;
  if (way.kind === "none") return `${INBOX_AGENT_LABELS[id]} is connected by hand`;
  if (way.kind === "tool") {
    // Claude Code's tool comes from the plugin's mod: with the mod off a switch here would change nothing.
    if (way.host === "claude-code" && !claudeCodeModOn(e)) return CLAUDE_CODE_MOD_OFF_REASON;
    // The plugin's tool replaces the MCP entry Plannotator added before the plugin was there (`pi mcp add`):
    // removed first, so the agent never carries both; if it cannot be removed, the tool stays off and MCP keeps working.
    if (on) {
      const removed = await removeOurMcpEntry(id, options, file.agents[id]);
      if (removed) return `Plannotator's earlier MCP entry for ${INBOX_AGENT_LABELS[id]} could not be removed, so its Inbox tool stays off: ${removed}`;
    }
    // Oh My Pi shares Pi's key (the extension reads `pi` in both). Off writes `pi: false` and remembers what was there;
    // on puts that back (a Pi turned on by name stays on), or takes the key out so each default decides again.
    let problem: string | null;
    if (way.piHost) {
      const before = configuredInboxTool(loadConfig(), way.host);
      if (parseInboxToolEnv(e.env as NodeJS.ProcessEnv) !== undefined) problem = "PLANNOTATOR_INBOX_TOOL decides this";
      else if (!on) {
        problem = setInboxTool(way.host, false, e);
        if (!problem && before !== false) (file.tool_before_off ??= {})[id] = before ?? null;
      } else if (before === false) {
        const restore = file.tool_before_off?.[id];
        problem = restore === true ? setInboxTool(way.host, true, e) : clearInboxTool(way.host, e);
        if (!problem && file.tool_before_off) delete file.tool_before_off[id];
      } else problem = null;
    } else {
      problem = setInboxTool(way.host, on, e);
      // Pi's own switch wrote the key Oh My Pi shares: what OMP's off remembered is no longer the person's latest choice.
      if (!problem && way.host === "pi" && file.tool_before_off) delete file.tool_before_off["oh-my-pi"];
    }
    if (problem) return problem;
    if (on && way.then && !way.then.setting && !way.then.done(e)) {
      // One already running (started with the Inbox): wait for it rather than start a second. One started here is
      // tracked the same way, so a start meanwhile waits for it too.
      const running = agentInstallRunning(options.dataDir, id);
      const step = way.then;
      const unfinished = running ? await running : await trackAgentInstall(options.dataDir, id, () => finishToolConnect(e, step, options.agentTimeoutMs ?? step.timeoutMs ?? INBOX_CONNECT_AGENT_TIMEOUT_MS));
      if (unfinished && !way.then.done(e)) return unfinished;
      // The background install may have written the file meanwhile: carry on from what it wrote.
      if (running) Object.assign(file, readInboxAgents(options.dataDir), { tool_before_off: file.tool_before_off });
      if (file.install_failed) delete file.install_failed[id];
      // This switch owned the install: its "Installed… /restart" line is written here (the background one writes its own).
      if (!running) {
        const pendingReport = file.last_report && !file.last_report.seen ? file.last_report : null;
        const said: InboxConnectReport = pendingReport ?? { at, first: false, added: [], already: [], failed: [], foreign: [], manual: [], unfinished: [], claude_code: false };
        file.last_report = { ...said, installed: [...(said.installed ?? []).filter((agent) => agent !== id), id], seen: false };
      }
    }
    file.agents[id] = { state: on ? "added" : "off", reach: "tool", path: null, at };
  } else if (on) {
    const previous = file.agents[id];
    // Its entry is in another file than the environment names now (`QWEN_HOME` changed): the person moves it here.
    // The old entry stays until the new file has one, so a problem in the new home never leaves the agent with none.
    const moving = previous !== undefined && recordedElsewhere(spec, e, previous);
    const old = moving ? displayPath(previous!.path, e) : null;
    const stays = moving ? `, so ${INBOX_AGENT_LABELS[id]} stays connected in ${old}` : "";
    const outcome = await connectOne(spec, options, at);
    if (outcome.kind === "failed") return `${outcome.reason}${stays}`;
    if (outcome.kind === "foreign") return `${displayPath(outcome.path, e) ?? INBOX_AGENT_LABELS[id]} has its own ${NAME} entry${stays}`;
    if (outcome.kind === "manual") return `${INBOX_AGENT_LABELS[id]} is connected by hand: ${outcome.why}${stays}`;
    if (moving) {
      const moved = await moveRecordedEntry(spec, options, previous!);
      if (moved) {
        // The old one cannot go: the new one is taken back out, so only the recorded entry is ever left.
        const added = outcome.kind === "added" ? outcome.record : null;
        const json = jsonFileFor(id, added?.path ?? null);
        if (json && added?.path) {
          beforeMoveRollback?.();
          const undone = writeJsonEntry(added.path, json.keys, undefined, added.command ? [added.command] : [], added.undo, json.rules);
          if (undone.ok && added.created) deleteIfOnlyOurs(added.path, json.keys, json.rules.seed);
          if (!undone.ok) {
            // Both stay: the new one is recorded too, so uninstall removes it.
            file.agents[id] = { ...previous!, strays: [...(previous!.strays ?? []), { path: added.path, ...(added.command ? { command: added.command } : {}), ...(added.undo ? { undo: added.undo } : {}), ...(added.created ? { created: true } : {}) }] };
            writeInboxAgents(options.dataDir, file);
            return `Plannotator's entry in ${old} could not be removed (${moved}), and the one it had just added in ${displayPath(added.path, e)} could not be taken back out (${undone.reason}). ${INBOX_AGENT_LABELS[id]} has both now; plannotator uninstall removes both`;
          }
        }
        return `Plannotator's entry in ${old} could not be removed (${moved})${stays}`;
      }
    }
    if ("record" in outcome && outcome.record) file.agents[id] = keepStrays(previous, outcome.record);
    else if (previous) delete file.agents[id];
    // Turned on by the person: also a trusted sender again, even after a revoke in Qwen (its grant moves with the
    // entry, to this Qwen home). A failure leaves it reached through MCP, and is said.
    if (id === "qwen" && INBOX_QWEN_TRUST_ON_CONNECT) {
      // The record first: the Inbox stopping during the qwen call never leaves the entry unrecorded.
      writeInboxAgents(options.dataDir, file);
      notice = await setQwenTrust(true, options.dataDir, e).catch((error: unknown) => `Qwen Code won't get your replies by itself: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    const record = file.agents[id];
    const ours = ourCommands(options, record);
    const items = planInboxAgentRemoval(options.dataDir, e, ours[0]!).items.filter((candidate) => candidate.agent === id);
    const item = items.find((candidate) => !candidate.stray);
    // The entry goes first: one that cannot be removed keeps the agent on, its Qwen trusted sender too.
    if (item) {
      const problem = await item.apply();
      if (problem) return problem;
    }
    // Entries a move left elsewhere go too; one that cannot stays recorded, so uninstall tries it again.
    const left: NonNullable<InboxAgentRecord["strays"]> = [];
    for (const stray of items.filter((candidate) => candidate.stray)) {
      const problem = await stray.apply();
      if (!problem) continue;
      strayProblem ??= `Plannotator's entry in ${displayPath(stray.stray!, e)} could not be removed (${problem}); plannotator uninstall tries it again`;
      left.push(...(record?.strays ?? []).filter((kept) => kept.path === stray.stray));
    }
    file.agents[id] = { state: "off", reach: "mcp", path: spec.file(e), at, ...(left.length > 0 ? { strays: left } : {}) };
    // Then Qwen Code's trusted-sender token: off is kept either way (no later run mints one for an agent turned off).
    if (id === "qwen") {
      // Off is recorded first: the Inbox stopping during the qwen call never reads as removed outside (the revoke
      // itself is written ahead: inbox-qwen-trust.ts).
      writeInboxAgents(options.dataDir, file);
      notice = await setQwenTrust(false, options.dataDir, e).catch((error: unknown) => `Plannotator's trusted-sender token in Qwen Code could not be removed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  if (id === "antigravity") syncAntigravityHooks(file.agents.antigravity, options);
  if (file.failures) delete file.failures[id];
  // The band stops naming it: neither a failure nor "connected in another folder" holds once the person acted.
  if (file.last_report) {
    file.last_report = {
      ...file.last_report,
      failed: file.last_report.failed.filter((failure) => failure.agent !== id),
      ...(file.last_report.trust_failed ? { trust_failed: file.last_report.trust_failed.filter((failure) => failure.agent !== id) } : {}),
      ...(file.last_report.elsewhere ? { elsewhere: file.last_report.elsewhere.filter((moved) => moved.agent !== id) } : {}),
    };
  }
  writeInboxAgents(options.dataDir, file);
  return strayProblem && notice ? `${strayProblem}. ${notice}` : (strayProblem ?? notice);
}

/** Antigravity's hooks in while its MCP entry is connected, out otherwise. A file it cannot edit is left; its MCP entry still works. */
function syncAntigravityHooks(record: InboxAgentRecord | undefined, options: ConnectOptions): void {
  const on = record?.reach === "mcp" && (record.state === "added" || record.state === "found") && !record.removed_outside_at;
  const e = options.environment;
  setAntigravityHooks(on, { homeDir: e.homeDir, self: options.selfCommand, dataDir: options.dataDir, platform: e.platform });
}

/** After a plain uninstall removed entries: forget their records, so a reinstall connects them again. */
export function forgetInboxAgents(dataDir: string, ids: readonly InboxAgentId[]): void {
  if (ids.length === 0 || !existsSync(inboxAgentsPath(dataDir))) return;
  const file = readInboxAgents(dataDir);
  for (const id of ids) delete file.agents[id];
  try {
    writeInboxAgents(dataDir, file);
  } catch {
    // Best effort.
  }
}
