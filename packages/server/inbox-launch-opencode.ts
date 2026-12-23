import { randomBytes } from "node:crypto";
import { askFolders } from "@plannotator/shared/inbox/folder-asks";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, constants as fsConstants } from "node:fs";
import { spawn as spawnChild } from "node:child_process";
import { createServer } from "node:net";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { inboxLaunchTokenOk, OPENCODE_LIST_RUN_MS, openCodeSessionModel, parseOpenCodeAgents, parseOpenCodeDefaultModel, parseOpenCodeModels, type InboxLaunchChoices, type InboxLaunchChoicesUnread } from "@plannotator/core/inbox-launch-choice";
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { OPENCODE_FORM_ELSEWHERE, OPENCODE_LAUNCH_ENV, OPENCODE_LAUNCH_SESSION_ENV, OPENCODE_LAUNCH_WATCH_ENV, openCodeEventData, openCodeSessionIdOk, openCodeWatchSeenFile, parseOpenCodeWatchList } from "@plannotator/shared/inbox/opencode-launch";
import { stripJsonComments } from "./agent-files";
import { agentVersionRun, createAgentEnvironmentFor, openCodeGeneration, openCodePluginInstalled, runUntilExit, type AgentEnvironment } from "./inbox-agents";
import { runFolder } from "./inbox-claude-usage";
import { OPENCODE_USAGE_ARGS } from "./inbox-opencode-usage";
import { launchChoiceCache } from "./inbox-launch-choice";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { powerShellInFolder, powerShellLiteral, powerShellOnceEnded, powerShellQuote, powerShellWithEnv } from "./inbox-launch-windows";
import { killLaunchChild, launchCliArgv } from "./inbox-launch-windows-cli";
import { windowsCommandLineOf } from "./inbox-launch-windows-processes";
import { windowsProcessStartedAt } from "./inbox-windows-process";
import { killWindowsProcessTree } from "@plannotator/ai/providers/command-path";
import { LOGIN_ENV_FALLBACKS, launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchDataDirArg, launchNoteText, launchSettingStartOf, launchTurnItem, writeLaunchNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext, type LaunchHostResult, type LaunchLive, type LaunchPermissionContext, type LaunchStartFailure, type LaunchTurnError } from "./inbox-launch-host";
import { createOpenCodePermissions, OPENCODE, OPENCODE_NAME, type OpenCodePermissionAsked } from "./inbox-launch-opencode-permission";
import { readOpenCodeListsOnServer, type OpenCodeListAnswers } from "./inbox-opencode-list-server";
import { sweepOpenCodeListLeftovers } from "./inbox-opencode-list-sweep";
import { loginEnvCredentials, redactSecrets } from "./inbox-secrets";
import { openCodeConfigFiles } from "./inbox-restart";

export { OPENCODE, OPENCODE_NAME };

interface OpenCodeRule {
  action: string;
  resource: string;
  effect: string;
}
/** In a session's metadata: the other folders the Inbox opened in it, so a later start takes out only its own rules. */
const ALSO_FOLDERS_META = "plannotator.also_folders";

/**
 * A session's rules and metadata with a coordinator's other projects' folders open, as OpenCode's own ACP server writes
 * its `additionalDirectories`: one allow rule a folder. Any other rule of the session comes after and wins. A folder with
 * a wildcard in its name is left out, as OpenCode refuses one. Null when nothing changes.
 */
export function openCodeAlsoFolders(folders: readonly string[], session: { permissions?: unknown; metadata?: unknown } = {}): { permissions: OpenCodeRule[]; metadata: Record<string, unknown> } | null {
  const rules = (of: readonly string[]): OpenCodeRule[] => of.map((folder) => ({ action: "external_directory", resource: join(folder, "*"), effect: "allow" }));
  const metadata = session.metadata && typeof session.metadata === "object" ? (session.metadata as Record<string, unknown>) : {};
  const kept = Array.isArray(session.permissions) ? (session.permissions as OpenCodeRule[]) : [];
  const was = Array.isArray(metadata[ALSO_FOLDERS_META]) ? (metadata[ALSO_FOLDERS_META] as unknown[]).filter((one): one is string => typeof one === "string") : [];
  const next = [...new Set(folders)].filter((folder) => !/[*?]/.test(folder));
  if (JSON.stringify(was) === JSON.stringify(next)) return null;
  const ours = rules(was);
  const others = kept.filter((rule) => !ours.some((one) => one.action === rule.action && one.resource === rule.resource && one.effect === rule.effect));
  return { permissions: [...rules(next), ...others], metadata: { ...metadata, [ALSO_FOLDERS_META]: next } };
}
export const OPENCODE_LAUNCH_MIN_VERSION = "2.0.19";
export const OPENCODE_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";
export const OPENCODE_PLUGIN_UPDATE = "opencode2 plugin update @plannotator/opencode";

const READY_MS = 30_000;
const PLUGIN_MS = 60_000;
const REQUEST_MS = 15_000;
const STOP_MS = 5_000;
const NOTE_TITLE_MAX = 80;
const NOTE_ERROR_MAX = 300;

export function openCodeCause(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return !line ? "" : /[.!?]$/.test(line) ? line : `${line}.`;
}

export function parseOpenCodeVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
}

/** `shares`: the plugin follows the shared server's watch list; without it, one server per session. */
export function installedOpenCodePlugin(cacheHome: string): { version: string; launches: boolean; shares: boolean } | null {
  const root = join(cacheHome, "opencode", "npm", "@plannotator");
  let specs: string[] = [];
  try {
    specs = readdirSync(root).filter((name) => name === "opencode" || name.startsWith("opencode@"));
  } catch {
    return null;
  }
  let best: { version: string; launches: boolean; shares: boolean } | null = null;
  for (const spec of specs) {
    let generations: string[] = [];
    try {
      generations = readdirSync(join(root, spec)).sort((a, b) => Number(b) - Number(a) || b.localeCompare(a));
    } catch {
      continue;
    }
    for (const generation of generations) {
      const dir = join(root, spec, generation, "node_modules", "@plannotator", "opencode");
      try {
        const version = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown }).version;
        if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) continue;
        const code = readFileSync(join(dir, "dist", "server.js"), "utf8");
        const launches = code.includes(OPENCODE_LAUNCH_ENV);
        if (!best || versionAtLeast(version, best.version)) best = { version, launches, shares: launches && code.includes(OPENCODE_LAUNCH_WATCH_ENV) };
        break;
      } catch {}
    }
  }
  return best;
}

export function openCodeSpawnEnv(login: Readonly<LaunchEnv>, dataDir: string | null, session: string | null, password: string, watchFile: string | null = null): LaunchEnv {
  const env = Object.fromEntries(Object.entries(launchSpawnEnv(login)).filter(([name]) => name !== "OPENCODE" && !name.startsWith("OPENCODE_SERVER_")));
  return {
    ...env,
    PLANNOTATOR_INBOX_TOOL: "1",
    [OPENCODE_LAUNCH_ENV]: "1",
    ...(session ? { [OPENCODE_LAUNCH_SESSION_ENV]: session } : {}),
    ...(watchFile ? { [OPENCODE_LAUNCH_WATCH_ENV]: watchFile } : {}),
    ...(dataDir ? { PLANNOTATOR_DATA_DIR: dataDir } : {}),
    // OpenCode 2 checks the current name before the legacy server password.
    OPENCODE_PASSWORD: password,
    OPENCODE_SERVER_USERNAME: "opencode",
    OPENCODE_SERVER_PASSWORD: password,
  };
}

function openCodeTerminalRun(bin: string, session: string, dataDir: string | null, auto = false): string {
  return `PLANNOTATOR_INBOX_TOOL=1 ${OPENCODE_LAUNCH_SESSION_ENV}=${shellQuote(session)} ${dataDir ? `PLANNOTATOR_DATA_DIR=${shellQuote(dataDir)} ` : ""}${bin} --standalone${auto ? " --auto" : ""} --session ${shellQuote(session)}`;
}

export function openCodeAttachCommand(bin: string, folder: string, session: string, dataDir: string | null = null, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const env = { PLANNOTATOR_INBOX_TOOL: "'1'", [OPENCODE_LAUNCH_SESSION_ENV]: powerShellLiteral(session), ...(dataDir ? { PLANNOTATOR_DATA_DIR: powerShellLiteral(dataDir) } : {}) };
    return powerShellInFolder(folder, powerShellWithEnv(env, `${bin} --standalone --session ${powerShellQuote(session)}`));
  }
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} && ${openCodeTerminalRun(bin, session, dataDir)}`)}`;
}

/**
 * A Terminal on the Inbox's shared server: OpenCode's own screen on the session the Inbox goes on running. The
 * password comes from the server's 0600 file, never the command line; the shell's pid, kept by `exec`, says a
 * watcher is there, so the server is not stopped under it.
 */
export function openCodeWatchCommand(bin: string, folder: string, session: string, url: string, secretFile: string, watcherPrefix: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const run = `$mark = ${powerShellLiteral(`${watcherPrefix}.`)} + $PID; try { [IO.File]::WriteAllText($mark, [string]$PID); ${bin} --server ${powerShellLiteral(url)} --session ${powerShellQuote(session)} } finally { Remove-Item -LiteralPath $mark -ErrorAction SilentlyContinue }`;
    return powerShellInFolder(folder, powerShellWithEnv({ OPENCODE_PASSWORD: `[IO.File]::ReadAllText(${powerShellLiteral(secretFile)})` }, run));
  }
  // One file per Terminal, named by its pid and moved into place whole.
  const mark = `${shellQuote(`${watcherPrefix}.`)}$$`;
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} && . ${shellQuote(secretFile)} && echo $$ > ${mark}.tmp && mv ${mark}.tmp ${mark} && exec ${bin} --server ${shellQuote(url)} --session ${shellQuote(session)}`)}`;
}

export const openCodeSecretFile = (watchFile: string) => `${watchFile}.env`;
export const openCodeWatcherPrefix = (watchFile: string, session: string) => `${watchFile}.watch.${session}`;
/** How long a watcher file still being written counts as a Terminal. */
const WATCHER_WRITE_MS = 5_000;
/** How long a watch command just handed out counts as a Terminal while it opens (Terminal starting, the login shell's rc files). */
const WATCHER_OPENING_MS = 15_000;

export function openCodeHandoffCommand(bin: string, folder: string, session: string, pid: number, dataDir: string | null = null): string {
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${openCodeTerminalRun(bin, session, dataDir)}`)}`;
}

/**
 * The words of a failed turn's error: a string as it is; OpenCode's nested error (`{ name, data: { message } }`) by
 * `data.message`, then `message`, then `name`. Never "[object Object]": empty when none of them is words.
 */
export function openCodeErrorText(error: unknown): string {
  if (typeof error === "string") return error;
  if ((typeof error === "number" && Number.isFinite(error)) || typeof error === "boolean") return String(error);
  if (!error || typeof error !== "object") return "";
  const e = error as { name?: unknown; message?: unknown; data?: unknown };
  const nested = e.data && typeof e.data === "object" ? (e.data as { message?: unknown }).message : undefined;
  for (const text of [nested, e.message, e.name]) if (typeof text === "string" && text.trim()) return text;
  return "";
}

/** A failed turn's words from OpenCode's `session.execution.failed` data: its `error`, else its `message`. */
export function openCodeFailedTurnText(data: { error?: unknown; message?: unknown }): string {
  return openCodeErrorText(data.error) || openCodeErrorText(data.message);
}

/** The most of OpenCode's own reason a failed start's line quotes (as much as of its last stderr line). */
const START_REASON_MAX = 200;

/**
 * OpenCode's own reason in an answer that refused a request (its error body, or the request's own error), for the
 * failed start's line: a JSON error's words (`openCodeErrorText`, else its `_tag`), else the first line. One line,
 * the person's home folder as ~, the server's password and the login's credential-like values hidden
 * (`redactSecrets`), `START_REASON_MAX` characters at most. "" when it says nothing.
 */
export function openCodeReason(answer: string, options: { home: string; hidden: readonly string[] }): string {
  let words: string;
  try {
    const parsed = JSON.parse(answer) as unknown;
    const tag = parsed && typeof parsed === "object" ? (parsed as { _tag?: unknown })._tag : undefined;
    words = openCodeErrorText(parsed) || (typeof tag === "string" ? tag : "");
  } catch {
    words = answer.split("\n").find((line) => line.trim()) ?? "";
  }
  let shown = redactSecrets(words, options.hidden);
  if (options.home.length > 1) shown = shown.split(options.home).join("~");
  return shown
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, START_REASON_MAX)
    .trim();
}

/**
 * What each list read keeps of OpenCode's output, in UTF-16 code units (JavaScript string length, not bytes): about
 * 16 million characters. A gateway provider (Vercel's, OpenRouter) lists hundreds of models, past the 64 Ki default.
 */
export const OPENCODE_LIST_OUTPUT_CAP = 16 * 1024 * 1024;
/** A list read that failed (a slow first run, a config mid-edit) is tried again this soon, doubling up to 5 minutes. */
const LIST_FAILED_AGAIN_MS = 15_000;
const LIST_FAILED_AGAIN_MAX_MS = 5 * 60_000;
/** Between a list key's parts: never in a path. */
const LIST_KEY_CUT = "\u0000";
/** A list read that found no login env runs the login shell again at most this often. */
const LIST_LOGIN_AGAIN_MS = 5 * 60_000;
/** The login shell's names this host keeps (`shellNames`): where OpenCode's files are, and an explicit config. */
const OPENCODE_SHELL_NAMES = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG"] as const;

/**
 * The env OpenCode's lists are read with: the login env through the launch filter (`launchSpawnEnv`), so a key or an
 * `OPENCODE_CONFIG` the person's shell sets counts as it does in the session. No `OPENCODE`, no `OPENCODE_SERVER_*`
 * and no `PLANNOTATOR_*` name: OpenCode may load Plannotator's plugin for the read, and it must not act as a session.
 */
export function openCodeListEnv(login: Readonly<LaunchEnv>): LaunchEnv {
  return Object.fromEntries(Object.entries(launchSpawnEnv(login)).filter(([name]) => name !== "OPENCODE" && !name.startsWith("OPENCODE_SERVER_") && !name.startsWith("PLANNOTATOR_")));
}

/**
 * What OpenCode's lists depend on besides its binary: its config files (`OPENCODE_CONFIG`, then the global folder's)
 * and its sign-in file. Only their change time and size, from `stat`: the sign-in file is never read.
 */
export function openCodeListStamp(e: AgentEnvironment): string {
  const data = e.env.XDG_DATA_HOME?.trim();
  const dataHome = data && isAbsolute(data) ? data : join(e.homeDir, ".local", "share");
  return [...openCodeConfigFiles(e), join(dataHome, "opencode", "auth.json")]
    .map((file) => {
      try {
        const stat = statSync(file);
        return `${stat.mtimeMs}:${stat.size}`;
      } catch {
        return "-";
      }
    })
    .join(",");
}

/** A project config file bigger than this is not read (its folder's default is then not named). */
export const OPENCODE_PROJECT_CONFIG_CAP = 256 * 1024;
/** A project's own OpenCode config files, in each folder from the one picked up to its git root (OpenCode's names). */
const OPENCODE_PROJECT_CONFIG_NAMES = ["opencode.jsonc", "opencode.json"] as const;

/** `path` is `root` or inside it (both real paths). */
const insideOf = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
/** `lstat`, never following a link; null when nothing is there (or it can't be looked at). */
const there = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

export type OpenCodeProjectModel = { kind: "model"; model: string } | { kind: "none" } | { kind: "unsure" };

/**
 * The model a project's own OpenCode config sets (`model`, provider/id), read as DATA: nothing of the project runs,
 * no plugin and no `.opencode` folder is loaded. Picking a folder in To must never run its code (OpenCode run there
 * would load its config and plugins), so OpenCode is never asked there.
 *
 * Reads `opencode.jsonc` and `opencode.json` in `folder` and each folder above it up to its git root (a `.git` there),
 * never above `home`; the nearest sets it. `none`: no project file sets `model` (OpenCode's own default, read in the
 * home folder, names it). `unsure` whenever the name could be wrong: a config file present but unreadable, invalid,
 * over 256 KiB, not a plain file or a link out of that tree; a `model` that is not a plain provider/id token; files
 * that set different models where which wins is not certain; a project file that also sets an agent's model or
 * changes the providers; a `.opencode/opencode.json(c)` (seen, never read); `OPENCODE_CONFIG_CONTENT` set with a
 * project `model`. A folder outside home (or not there) is not read: `unsure`.
 */
export function openCodeProjectModel(folder: string, home: string, options: { configContent?: boolean } = {}): OpenCodeProjectModel {
  const unsure = { kind: "unsure" } as const;
  let top: string;
  let start: string;
  try {
    top = realpathSync(home);
    start = realpathSync(folder);
  } catch {
    return unsure;
  }
  if (!insideOf(start, top)) return unsure;
  // The folders OpenCode would look in: the one picked, then up to its git root, never above home.
  const dirs: string[] = [];
  for (let dir = start; ; ) {
    dirs.push(dir);
    if (dir === top || there(join(dir, ".git"))) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const root = dirs[dirs.length - 1]!;
  const found: { at: number; name: string; model: string }[] = [];
  let changesProviders = false;
  for (const [at, dir] of dirs.entries()) {
    // Seen, never read: an `.opencode` folder's own config (a link there is not followed, so it may hold one).
    const dotFolder = there(join(dir, ".opencode"));
    if (dotFolder?.isSymbolicLink()) return unsure;
    if (dotFolder?.isDirectory() && OPENCODE_PROJECT_CONFIG_NAMES.some((name) => there(join(dir, ".opencode", name)))) return unsure;
    for (const name of OPENCODE_PROJECT_CONFIG_NAMES) {
      const read = readProjectConfig(join(dir, name), root);
      if (read === null) continue;
      if (read === false) return unsure;
      if (read.agentModel) return unsure;
      if (read.changesProviders) changesProviders = true;
      if (read.model === false) return unsure;
      if (read.model !== null) found.push({ at, name, model: read.model });
    }
  }
  if (found.length === 0) return changesProviders ? unsure : { kind: "none" };
  if (options.configContent) return unsure;
  const nearest = found[0]!;
  // Nearest wins between files of one name; files of the two names that disagree: which wins is not certain.
  if (found.some((f) => f.model !== nearest.model && (f.at === nearest.at || f.name !== nearest.name))) return unsure;
  return { kind: "model", model: nearest.model };
}

/**
 * One project config file as data. null: not there. false: there, but not read (unreadable, too big, not a plain file,
 * a link out of `root`, not a JSON object). `model`: its top-level `model` (null: none; false: not a provider/id token).
 */
function readProjectConfig(path: string, root: string): { model: string | null | false; agentModel: boolean; changesProviders: boolean } | null | false {
  let at = path;
  try {
    const link = lstatSync(path);
    if (link.isSymbolicLink()) {
      at = realpathSync(path);
      if (!insideOf(at, root)) return false;
    } else if (!link.isFile()) return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR" ? null : false;
  }
  let text: string;
  let fd: number | null = null;
  try {
    // Non-blocking: a named pipe at this path would otherwise hold the open, and the whole server with it.
    fd = openSync(at, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > OPENCODE_PROJECT_CONFIG_CAP) return false;
    const buffer = Buffer.alloc(OPENCODE_PROJECT_CONFIG_CAP + 1);
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, size);
      if (n <= 0) break;
      size += n;
    }
    if (size > OPENCODE_PROJECT_CONFIG_CAP) return false;
    text = buffer.subarray(0, size).toString("utf8").replace(/^\uFEFF/, "");
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(text));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const config = parsed as Record<string, unknown>;
  const agents = config.agent;
  const agentModel = !!agents && typeof agents === "object" && Object.values(agents).some((agent) => !!agent && typeof agent === "object" && "model" in agent);
  const changesProviders = "provider" in config || "enabled_providers" in config || "disabled_providers" in config;
  if (!("model" in config)) return { model: null, agentModel, changesProviders };
  const model = config.model;
  const ok = typeof model === "string" && inboxLaunchTokenOk(model) && /^[^/]+\/.+$/.test(model);
  return { model: ok ? model : false, agentModel, changesProviders };
}

/** OpenCode's lists when they could not be read: empty, with why, as a code (the window has the words). */
export function openCodeUnread(why: InboxLaunchChoicesUnread): Omit<InboxLaunchChoices, "last"> {
  return { models: [], efforts: [], effort_word: "Variant", unread: why };
}

/** The lists while they are being read (a read longer than the offer's wait): the menu has Default and says so. */
export const OPENCODE_CHOICES_READING: Omit<InboxLaunchChoices, "last"> = { models: [], efforts: [], effort_word: "Variant", reading: true };


export function openCodeFormNote(title: unknown): string {
  const shown = launchNoteText(title, NOTE_TITLE_MAX);
  return shown ? `OpenCode asked something the Inbox can't show yet (“${shown}”); answered Cancel.` : "OpenCode asked something the Inbox can't show yet; answered Cancel.";
}

export function openCodeTurnErrorNote(error: string): string {
  const shown = launchNoteText(error, NOTE_ERROR_MAX);
  return shown ? `OpenCode's turn ended with an error: ${shown}` : "OpenCode's turn ended with an error.";
}


const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? done(address.port) : fail(new Error("no port"))));
    });
  });

type Ending = "stop" | "handoff" | "restart" | "close";

interface OpenCodeServer {
  launchId: string;
  folder: string;
  session: string | null;
  proc: ServerProc;
  url: string;
  auth: string;
  exited: boolean;
  exitCode: number | null;
  ending: Ending | null;
  busySince: number | null;
  /** When it last sent an event for its session other than a turn's start (ms): `LaunchLive.lastOutputAt`. */
  outputAt?: number;
  /** This turn's tools called and not yet ended: `LaunchLive.callOpen`. */
  openTools: Set<string>;
  /** Its event stream is open: when it ends or fails with the server still up, its output can't be told. */
  hearing?: boolean;
  /** The last turn's failure (its note is in the thread): null once a turn starts or one ends otherwise. */
  failed?: LaunchTurnError | null;
  /**
   * Since when an item the session took is this server's next turn's (`launchTurnItem`): its spawn, then each turn's
   * end. The item the session took before a restart is never the new server's.
   */
  itemsSince: number;
  stderr: string;
  ended: Promise<number>;
  events: AbortController;
  /** Its env's credential-like values (its own password, the login's keys): never quoted on a line (`openCodeReason`). */
  hidden: string[];
  watchFile?: string;
  envKey?: string;
  /** Adopted from an earlier Inbox: busy as its plugin's polls say until this Inbox hears a turn start or end. */
  busyFromPolls?: boolean;
  /** The shared server's session records, a start's too before OpenCode named its session. */
  members?: Set<OpenCodeServer>;
  /** Set on a session that runs on the shared server: ending it only takes it off the watch list. */
  shared?: OpenCodeServer;
  hosts?: Map<string, OpenCodeServer>;
  /** The shared server: whose each running background shell is (its exit names only the shell). */
  shells?: Map<string, OpenCodeServer>;
  release?: (code: number) => void;
}

export const LET_GO_MS = 3_000;
/** The shared server stops this long after its last session left. */
export const SHARED_IDLE_MS = 60_000;
/** How long the next Inbox waits for a recorded shared server to answer before it looks at its command line. */
export const ADOPT_MS = 30_000;

/** What the Inbox holds of a server's process: its own child, or the shared server an earlier Inbox started. */
interface ServerProc {
  readonly pid: number;
  kill(signal?: NodeJS.Signals): void;
}
interface Spawned {
  proc: ServerProc;
  exited: Promise<number>;
  stderr: ReadableStream<Uint8Array> | null;
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const signal = (pid: number, name: NodeJS.Signals) => {
  if (killWindowsProcessTree(pid)) return;
  try {
    process.kill(pid, name);
  } catch {}
};

/**
 * A process this Inbox did not start: ended once its pid is gone. Signalled only once `trust()` proved it the server
 * (a process that took a dead server's pid is never signalled); `forget()` ends it here without a signal.
 */
const watchPid = (pid: number): Spawned & { trust(): void; forget(): void } => {
  let trusted = false;
  let done!: (code: number) => void;
  const exited = new Promise<number>((resolve) => (done = resolve));
  const timer = setInterval(() => {
    if (pidAlive(pid)) return;
    clearInterval(timer);
    done(0);
  }, 500);
  (timer as { unref?: () => void }).unref?.();
  return {
    proc: { pid, kill: (name) => void (trusted && signal(pid, name ?? "SIGTERM")) },
    exited,
    stderr: null,
    trust: () => void (trusted = true),
    forget: () => {
      clearInterval(timer);
      done(0);
    },
  };
};

export const openCodeWatchListFile = (dataDir: string, id: string) => join(dataDir, "inbox", `opencode-sessions-${id}.json`);

// What of the login env OpenCode runs on (where it finds things, its own settings, sign-ins): a session started
// after one of these changed gets a new shared server. Not the whole env: a shell's prompt tools export new values each time.
const keyName = (name: string) =>
  /^(PATH|HOME|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|OLLAMA_HOST)$/.test(name) ||
  /^(https?|all|no)_proxy$/i.test(name) ||
  /^(XDG|OPENCODE|AWS|AZURE|GOOGLE|GCP|VERTEX|ANTHROPIC|OPENAI|GEMINI|GROQ|MISTRAL|OPENROUTER|DEEPSEEK|XAI|CLOUDFLARE)_/.test(name) ||
  /_(API_KEY|TOKEN|SECRET|CREDENTIALS?)$/.test(name);
export const openCodeEnvKey = (env: Readonly<LaunchEnv>) =>
  JSON.stringify(Object.entries(env).filter(([name]) => keyName(name) && name !== "OPENCODE_PASSWORD" && name !== "OPENCODE_SERVER_PASSWORD").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** A turn's start and its ends: no tool of the turn before is still open. */
const TURN_EDGES = new Set<unknown>(["session.execution.started", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);

interface Spawning {
  cancel: "stop" | "handoff" | null;
  done: Promise<void>;
}

export function createOpenCodeLaunchHost(ctx: LaunchHostContext, options: { readyMs?: number; pluginMs?: number; listMs?: number; idleMs?: number; adoptMs?: number } = {}) {
  const idleMs = options.idleMs ?? SHARED_IDLE_MS;
  const adoptMs = options.adoptMs ?? ADOPT_MS;
  const readyMs = options.readyMs ?? READY_MS;
  const pluginMs = options.pluginMs ?? PLUGIN_MS;
  const listMs = options.listMs ?? OPENCODE_LIST_RUN_MS;
  const dataDirArg = launchDataDirArg(ctx);
  const windows = ctx.platform === "win32";
  const cacheHome = () => ctx.shell()?.XDG_CACHE_HOME ?? ctx.ownEnv().XDG_CACHE_HOME ?? join(ctx.homeDir, ".cache");
  const binOf = (e: AgentEnvironment): string | null => e.which("opencode2") ?? (openCodeGeneration(e) === "2" ? e.which("opencode") : null);

  const procs = new Map<string, OpenCodeServer>();
  /** Every server this host runs, one still making its session (not in `procs` yet) included: `close` ends them all. */
  const serving = new Set<OpenCodeServer>();
  const spawning = new Map<string, Spawning>();
  let threads: LaunchPermissionContext | null = null;
  let permissions: ReturnType<typeof createOpenCodePermissions> | null = null;
  let notes = 0;

  const running = (session: string): OpenCodeServer | null => {
    const s = procs.get(session);
    return s && !s.exited ? s : null;
  };

  const call = async (s: OpenCodeServer, method: string, route: string, body?: unknown, ms = REQUEST_MS): Promise<Response> =>
    fetch(`${s.url}${route}`, {
      method,
      headers: { authorization: s.auth, "x-opencode-directory": encodeURIComponent(s.folder), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
  const json = async <T>(s: OpenCodeServer, method: string, route: string, body?: unknown): Promise<T> => {
    const response = await call(s, method, route, body);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  };

  /** A start again opens the folders on record now. One that fails leaves the session as it was: OpenCode asks there. */
  const refreshAlsoFolders = async (s: OpenCodeServer, launch: InboxLaunchRecord, session: string): Promise<void> => {
    if (!launch.also_folders) return;
    const route = `/api/session/${session}`;
    try {
      const info = await json<{ data?: { permissions?: unknown; metadata?: unknown } } | null>(s, "GET", route);
      if (!info?.data) return;
      const next = openCodeAlsoFolders(launch.also_folders, info.data);
      if (next) await json(s, "PATCH", route, next);
    } catch (error) {
      ctx.startLog(launch.id, `the other projects' folders: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const note = (launchId: string, session: string, body: string, key: string) => {
    const root = threads?.rootOf(launchId);
    if (!threads || !root) return;
    writeLaunchNote(threads, root, { author: { host: OPENCODE, session, name: OPENCODE_NAME }, body, key }, ctx.log);
  };

  const onEvent = (s: OpenCodeServer, event: { type?: unknown; data?: Record<string, any> }) => {
    // A background shell's events name its session inside (`info.metadata.sessionID`), not at their top.
    if (typeof event.type === "string" && event.type.startsWith("shell.")) {
      if (s.session) ctx.steps?.opencodeShell(s.launchId, s.session, event);
      return;
    }
    const data: Record<string, any> = openCodeEventData(event.type, event.data) ?? {};
    if (!s.session || data.sessionID !== s.session) return;
    ctx.steps?.opencode(s.launchId, event);
    if (event.type !== "session.execution.started") s.outputAt = Date.now();
    if (TURN_EDGES.has(event.type)) s.busyFromPolls = false;
    // A tool runs from its call to its end (a task tool's sub-agent too: its own session's events are not read here).
    if (typeof data.id === "string" && event.type === "session.tool.called") s.openTools.add(data.id);
    else if (typeof data.id === "string" && (event.type === "session.tool.success" || event.type === "session.tool.failed")) s.openTools.delete(data.id);
    else if (TURN_EDGES.has(event.type)) s.openTools.clear();
    switch (event.type) {
      case "session.execution.started":
        s.busySince ??= Date.now();
        s.failed = null;
        threads?.onChange();
        return;
      case "session.execution.failed": {
        s.busySince = null;
        const text = openCodeFailedTurnText(data);
        if (existsSync(ctx.launchDir(s.launchId))) ctx.startLog(s.launchId, `opencode ${s.session}: the turn ended with an error: ${text.slice(0, 2000)}`);
        const at = Date.now();
        const key = `${at}-${++notes}`;
        note(s.launchId, s.session, openCodeTurnErrorNote(text), `opencode-error-${s.launchId}-${key}`);
        // The run line's "couldn't answer" (`turnError`), until the next turn starts; Try again sends the item the
        // plugin handed it for this turn (`delivered`), if it took one since the turn before.
        s.failed = { key, text, at, noted: true, item: launchTurnItem(ctx.bridge.runStateOf(s.session), s.itemsSince) };
        s.itemsSince = Date.now();
        threads?.onChange();
        return;
      }
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        s.busySince = null;
        s.failed = null;
        s.itemsSince = Date.now();
        threads?.onChange();
        return;
      case "permission.asked":
        if (typeof data.id === "string" && Array.isArray(data.resources) && typeof data.action === "string") permissions?.asked(s, data as OpenCodePermissionAsked);
        return;
      case "permission.replied":
        if (typeof data.requestID === "string") permissions?.replied(data.requestID);
        return;
      case "form.created": {
        const id = data.id ?? data.formID;
        if (typeof id !== "string") return;
        // Nobody sees OpenCode's own screen here. Its question tool's form is cancelled with words that send the model
        // to the Inbox, so the turn goes on and the question comes as an Inbox question (a cancel without them ends
        // the turn). Any other form (web search's provider pick) is cancelled plainly, with a note in the thread.
        const asks = data.metadata?.kind === "question";
        const route = `/api/session/${s.session}/form/${encodeURIComponent(id)}${asks ? `?message=${encodeURIComponent(OPENCODE_FORM_ELSEWHERE)}` : ""}`;
        void call(s, "DELETE", route).then(
          (response) => ctx.startLog(s.launchId, `opencode form ${id}: ${!response.ok ? `could not be cancelled (${response.status})` : asks ? "sent to ask in the Inbox" : "answered cancelled"}`),
          () => ctx.startLog(s.launchId, `opencode form ${id}: could not be cancelled`),
        );
        if (!asks) note(s.launchId, s.session, openCodeFormNote(data.title), `opencode-form-${s.launchId}-${id}`);
        return;
      }
    }
  };

  const listen = (s: OpenCodeServer) => {
    void (async () => {
      try {
        const response = await fetch(`${s.url}/api/event`, { headers: { authorization: s.auth }, signal: s.events.signal });
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        s.hearing = true;
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          for (let cut = buffer.indexOf("\n\n"); cut >= 0; cut = buffer.indexOf("\n\n")) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = block
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim())
              .join("\n");
            if (!data) continue;
            try {
              const event = JSON.parse(data) as { type?: unknown; data?: Record<string, any> };
              if (!s.hosts) onEvent(s, event);
              // A background shell names its session inside, and its exit only the shell: looked up, never asked of every session.
              else if (event.type === "shell.created") {
                const info = event.data?.info;
                const h = s.hosts.get(info?.metadata?.sessionID);
                if (h && !h.exited && typeof info.id === "string") {
                  s.shells!.set(info.id, h);
                  onEvent(h, event);
                }
              } else if (event.type === "shell.exited") {
                const h = s.shells!.get(event.data?.id);
                s.shells!.delete(event.data?.id);
                if (h && !h.exited) onEvent(h, event);
              } else {
                const sessionID = openCodeEventData(event.type, event.data)?.sessionID;
                const h = typeof sessionID === "string" ? s.hosts.get(sessionID) : undefined;
                if (h && !h.exited) onEvent(h, event);
              }
            } catch {}
          }
        }
      } catch {}
      s.hearing = false;
      // A shell that exits from here on is not heard: no job is known to run any more.
      for (const h of s.hosts?.values() ?? [s]) ctx.steps?.jobsGone(h.launchId);
    })();
  };

  type SpawnResult = { ok: true; server: OpenCodeServer } | { ok: false; cancelled: boolean; missing: boolean; text: string; output: string };

  /** `launchId` "" is the shared server. */
  type BootOptions = { launchId: string; folder: string; cwd: string; session: string | null; env: LaunchEnv; password: string; path: string; log: (text: string) => void; prepare?: (s: OpenCodeServer) => void; spawn?: (argv: string[]) => Spawned };
  const ownChild = (argv: string[], o: BootOptions): Spawned => {
    const env: LaunchEnv = o.env;
    const proc = Bun.spawn(argv, { cwd: o.cwd, env, stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
    return { proc: { pid: proc.pid, kill: (name) => killLaunchChild(proc, ctx.platform, name) }, exited: proc.exited, stderr: proc.stderr as ReadableStream<Uint8Array> };
  };
  const boot = async (o: BootOptions): Promise<SpawnResult> => {
    const port = await freePort();
    let spawned: Spawned;
    try {
      const { which } = createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env: o.env });
      const argv = launchCliArgv([o.path, "serve", "--hostname", "127.0.0.1", "--port", String(port)], ctx.platform, which);
      spawned = o.spawn ? o.spawn(argv) : ownChild(argv, o);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, cancelled: false, missing: false, text: openCodeCause(text), output: text };
    }
    const s = serverRecord(o, `http://127.0.0.1:${port}`, `Basic ${btoa(`opencode:${o.password}`)}`, loginEnvCredentials(o.env), spawned);
    return ready(s, o, spawned.proc);
  };
  const serverRecord = (o: Pick<BootOptions, "launchId" | "folder" | "session" | "log" | "prepare">, url: string, auth: string, hidden: string[], spawned: Spawned): OpenCodeServer => {
    const { proc } = spawned;
    const session = o.session;
    const s: OpenCodeServer = { launchId: o.launchId, folder: o.folder, session, proc, url, auth, exited: false, exitCode: null, ending: null, busySince: null, openTools: new Set(), itemsSince: Date.now(), stderr: "", ended: null as never, events: new AbortController(), hidden };
    s.ended = spawned.exited.then((code) => {
      s.exited = true;
      s.exitCode = code;
      s.busySince = null;
      ctx.steps?.turnEnd(s.launchId);
      ctx.steps?.jobsGone(s.launchId);
      s.events.abort();
      permissions?.processEnded(s);
      if (!o.launchId || existsSync(ctx.launchDir(o.launchId))) o.log(`opencode serve ${s.session ?? (o.launchId ? "" : "(shared)")}: exited ${code}${s.ending ? ` (${s.ending})` : ""}${s.stderr.trim() ? `\n[stderr]\n${s.stderr.trim().slice(-2000)}` : ""}`);
      threads?.onChange();
      return code;
    });
    if (session) procs.set(session, s);
    o.prepare?.(s);
    serving.add(s);
    void s.ended.then(() => serving.delete(s));
    if (spawned.stderr) {
      const stream = spawned.stderr;
      void (async () => {
        const decoder = new TextDecoder();
        try {
          for await (const chunk of stream) s.stderr = `${s.stderr}${decoder.decode(chunk, { stream: true })}`.slice(-8000);
        } catch {}
      })();
    }
    return s;
  };
  const ready = async (s: OpenCodeServer, o: Pick<BootOptions, "cwd" | "session" | "launchId" | "log">, proc: ServerProc): Promise<SpawnResult> => {
    const session = o.session;
    const fail = async (why: string): Promise<SpawnResult> => {
      const endedItself = s.exited;
      if (!s.exited) proc.kill("SIGTERM");
      await Promise.race([s.ended, Bun.sleep(2_000)]);
      if (session && procs.get(session) === s) procs.delete(session);
      const said = endedItself ? s.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200) : undefined;
      return { ok: false, cancelled: false, missing: false, text: openCodeCause(why || said || "It exited before it answered"), output: `opencode serve\n${s.stderr.trim().slice(-2000)}` };
    };
    const until = Date.now() + readyMs;
    for (;;) {
      if (s.exited) return fail("");
      const answer = await call(s, "GET", "/api/info", undefined, 2_000).catch(() => null);
      if (answer?.ok) break;
      if (Date.now() > until) return fail(`OpenCode did not answer within ${Math.round(readyMs / 1000)} s`);
      await Bun.sleep(50);
    }
    const pluginUntil = Date.now() + pluginMs;
    for (;;) {
      if (s.exited) return fail("");
      const listed = await json<{ data?: { id?: string; state?: { status?: unknown; error?: unknown } }[] }>(s, "GET", "/api/plugin").catch(() => null);
      const ours = listed?.data?.find((plugin) => plugin.id === "plannotator");
      if (ours?.state?.status === "failed") return fail(`Plannotator's OpenCode plugin did not load: ${String(ours.state.error ?? "")}`);
      if (ours?.state?.status === "active") break;
      if (Date.now() > pluginUntil) return fail("Plannotator's OpenCode plugin did not load in OpenCode");
      await Bun.sleep(100);
    }
    listen(s);
    o.log(`opencode serve on ${s.url} in ${o.cwd}${session ? `, session ${session}` : o.launchId ? "" : " (shared)"}: ready`);
    return { ok: true, server: s };
  };

  const spawnServer = async (launch: InboxLaunchRecord, session: string | null, login: Readonly<LaunchEnv>, cancelled: () => boolean): Promise<SpawnResult> => {
    const password = randomBytes(24).toString("base64url");
    const env = openCodeSpawnEnv(login.PATH ? login : ((await ctx.environment()).env as LaunchEnv), dataDirArg(), session, password);
    const path = binOf(await ctx.environment());
    if (!path) return { ok: false, cancelled: false, missing: true, text: "opencode2 is not on the Inbox's PATH.", output: "opencode2 not found" };
    if (cancelled()) return { ok: false, cancelled: true, missing: false, text: "", output: "" };
    return boot({ launchId: launch.id, folder: launch.folder, cwd: launch.folder, session, env, password, path, log: (text) => ctx.startLog(launch.id, text) });
  };

  // The current shared server; one started with an older login env keeps its sessions until they end.
  let shared: OpenCodeServer | null = null;
  let sharing: { key: string; result: Promise<SpawnResult> } | null = null;
  let wanted: string | null = null;
  const sharesNow = () => installedOpenCodePlugin(cacheHome())?.shares === true;
  const liveHosts = (server: OpenCodeServer) => [...server.hosts!.values()].filter((h) => !h.exited);
  const listDir = join(ctx.dataDir, "inbox");
  // The shared servers outlive the Inbox that started them: the next one adopts them from this record.
  const recordFile = join(listDir, "opencode-server.json");
  type SharedRecord = { pid: number; url: string; password: string; envKey: string; watchFile: string };
  const readRecords = (): (SharedRecord & { current?: boolean })[] => {
    try {
      const servers = (JSON.parse(readFileSync(recordFile, "utf8")) as { servers?: unknown }).servers;
      return Array.isArray(servers) ? servers.filter((r): r is SharedRecord => typeof r?.pid === "number" && typeof r.url === "string" && typeof r.password === "string" && typeof r.envKey === "string" && typeof r.watchFile === "string") : [];
    } catch {
      return [];
    }
  };
  const records = new Map<OpenCodeServer, SharedRecord>();
  const writeRecords = () => {
    try {
      if (records.size === 0) return rmSync(recordFile, { force: true });
      mkdirSync(listDir, { recursive: true, mode: 0o700 });
      const servers = [...records].map(([server, record]) => ({ ...record, current: server === shared }));
      writeFileSync(`${recordFile}.${process.pid}.tmp`, JSON.stringify({ servers }), { mode: 0o600 });
      renameSync(`${recordFile}.${process.pid}.tmp`, recordFile);
    } catch (error) {
      ctx.log(`opencode: could not keep the shared servers' record: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const writeWatchList = (server: OpenCodeServer) => {
    const file = server.watchFile!;
    const hosts = server.exited ? [] : liveHosts(server).filter((h) => h.session);
    // `launches`: which launch each session is, for the Inbox that adopts this server.
    const launches = Object.fromEntries(hosts.map((h) => [h.session!, { launch: h.launchId, folder: h.folder }]));
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessions: hosts.map((h) => h.session!), launches }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch (error) {
      ctx.log(`opencode: could not write the watch list: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /** Whether `pid` is OpenCode's screen on `server` (a pid another program took since is not). */
  const watchesServer = (pid: number, server: OpenCodeServer, seenAt: number): boolean => {
    if (!pidAlive(pid)) return false;
    if (process.platform === "win32") return (windowsProcessStartedAt(pid) || 0) <= seenAt;
    try {
      const env: LaunchEnv = { PATH: "/usr/bin:/bin" };
      const command = Bun.spawnSync(["/bin/ps", "-o", "command=", "-p", String(pid)], { env, stdout: "pipe", stderr: "ignore", windowsHide: true }).stdout.toString();
      return new RegExp(`--server '?${server.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'?(\\s|$)`).test(command);
    } catch {
      // No ps here: alive is all that can be known.
      return true;
    }
  };
  /** How many Terminals watch a session on `server` now; the file of one that closed is removed. */
  // Watch commands handed out whose Terminal has not said it is there yet; one is used up by each Terminal that does.
  const opening = new Map<OpenCodeServer, number[]>();
  const seen = new Map<OpenCodeServer, Set<string>>();
  const watchersOf = (server: OpenCodeServer): number => {
    const prefix = `${basename(server.watchFile!)}.watch.`;
    const known = seen.get(server) ?? new Set<string>();
    seen.set(server, known);
    const soon = (opening.get(server) ?? []).filter((until) => until > Date.now());
    let live = 0;
    try {
      for (const name of readdirSync(listDir)) {
        if (!name.startsWith(prefix)) continue;
        const file = join(listDir, name);
        if (name.endsWith(".tmp")) {
          let age = Infinity;
          try {
            age = Date.now() - statSync(file).mtimeMs;
          } catch {}
          if (!server.exited && age < WATCHER_WRITE_MS) live++;
          else rmSync(file, { force: true });
          continue;
        }
        if (!known.has(name)) {
          known.add(name);
          soon.shift();
        }
        const pid = Number(/\.(\d+)$/.exec(name)?.[1]);
        if (!server.exited && pid > 0 && watchesServer(pid, server, statSync(file).mtimeMs)) live++;
        else rmSync(file, { force: true });
      }
    } catch {}
    opening.set(server, soon);
    return server.exited ? 0 : live + soon.length;
  };
  const idleTimers = new Map<OpenCodeServer, ReturnType<typeof setTimeout>>();
  const retireIfIdle = (server: OpenCodeServer) => {
    if (server.exited || server.members!.size > 0) return;
    if (server !== shared && watchersOf(server) === 0) return void end(server, "close");
    if (idleTimers.has(server)) return;
    const timer = setTimeout(() => {
      idleTimers.delete(server);
      if (closed || server.members!.size > 0) return;
      // A Terminal still on it: looked at again a while later.
      if (watchersOf(server) > 0) return retireIfIdle(server);
      // No start may take a server that is stopping.
      if (shared === server) shared = null;
      void end(server, "close");
    }, idleMs);
    (timer as { unref?: () => void }).unref?.();
    idleTimers.set(server, timer);
  };
  const detached = (argv: string[], o: BootOptions): Spawned => {
    mkdirSync(listDir, { recursive: true, mode: 0o700 });
    const logFile = join(listDir, "opencode-server.log");
    let big = false;
    try {
      big = statSync(logFile).size > 1_000_000;
    } catch {}
    const log = openSync(logFile, big ? "w" : "a", 0o600);
    const childEnv: LaunchEnv = o.env;
    try {
      const child = spawnChild(argv[0]!, argv.slice(1), { cwd: o.cwd, env: childEnv, detached: true, stdio: ["ignore", "ignore", log], windowsHide: true });
      const exited = new Promise<number>((done) => {
        child.once("exit", (code) => done(code ?? 1));
        child.once("error", () => done(1));
      });
      child.unref();
      const pid = child.pid;
      if (!pid) throw new Error(`${argv[0]} did not start`);
      return { proc: { pid, kill: (name) => signal(pid, name ?? "SIGTERM") }, exited, stderr: null };
    } finally {
      closeSync(log);
    }
  };
  /** Shared-server bookkeeping on a server record, whether this Inbox started it or adopted it. */
  const track = (server: OpenCodeServer, record: SharedRecord) => {
    server.hosts = new Map();
    server.shells = new Map();
    server.members = new Set();
    server.watchFile = record.watchFile;
    server.envKey = record.envKey;
    records.set(server, record);
    writeRecords();
    try {
      writeFileSync(openCodeSecretFile(record.watchFile), windows ? record.password : `export OPENCODE_PASSWORD=${shellQuote(record.password)}\n`, { mode: 0o600 });
    } catch {}
    void server.ended.then((code) => {
      clearTimeout(idleTimers.get(server));
      idleTimers.delete(server);
      for (const h of server.members!) {
        if (h.exited) continue;
        h.ending ??= server.ending;
        h.exited = true;
        h.exitCode = code;
        h.busySince = null;
        ctx.steps?.jobsGone(h.launchId);
        permissions?.processEnded(h);
        h.release?.(code);
      }
      if (shared === server) shared = null;
      records.delete(server);
      writeRecords();
      for (const file of [record.watchFile, openCodeWatchSeenFile(record.watchFile), openCodeSecretFile(record.watchFile)]) rmSync(file, { force: true });
      watchersOf(server);
      opening.delete(server);
      seen.delete(server);
      threads?.onChange();
    });
  };
  /** `opens`: Open in Terminal is opening one now (Copy attach command's words are only read). */
  const watchCommand = (s: OpenCodeServer, opens = false) => {
    const server = s.shared!;
    if (opens) opening.set(server, [...(opening.get(server) ?? []).filter((until) => until > Date.now()), Date.now() + WATCHER_OPENING_MS]);
    return openCodeWatchCommand(binName, s.folder, s.session!, server.url, openCodeSecretFile(server.watchFile!), openCodeWatcherPrefix(server.watchFile!, s.session!), ctx.platform);
  };
  const makeCurrent = (server: OpenCodeServer) => {
    const old = shared;
    shared = server;
    writeRecords();
    if (old) retireIfIdle(old);
  };
  /** What a session on an adopted server waits on: OpenCode's asks raised while no Inbox listened. */
  const replayPending = async (h: OpenCodeServer) => {
    for (const [route, type] of [["permission", "permission.asked"], ["form", "form.created"]] as const) {
      const pending = await json<{ data?: Record<string, unknown>[] }>(h, "GET", `/api/session/${h.session}/${route}`).catch(() => null);
      for (const data of pending?.data ?? []) onEvent(h, { type, data });
    }
  };
  /**
   * Whether a recorded pid is still its server: it answers with its own password (a wrong one: another server took the
   * port), or, silent for `ADOPT_MS` (just woken, busy), its command line is that server's own `serve --port`.
   */
  const answersAsOurs = async (server: OpenCodeServer, record: SharedRecord): Promise<"ours" | "not ours" | "hung"> => {
    const until = Date.now() + adoptMs;
    while (pidAlive(record.pid)) {
      const info = await call(server, "GET", "/api/info", undefined, 2_000).catch((error: unknown) => (error instanceof Error && error.name === "TimeoutError" ? null : "refused"));
      // Refused: nothing listens there, so waiting longer changes nothing.
      if (info === "refused") break;
      if (info) return info.ok ? "ours" : "not ours";
      if (Date.now() > until) break;
      await Bun.sleep(500);
    }
    if (!pidAlive(record.pid)) return "not ours";
    const port = new URL(record.url).port;
    const servesIt = (command: string) => (/\bserve\b/.test(command) && command.includes(`--port ${port}`) ? "hung" : "not ours");
    if (process.platform === "win32") return servesIt((await windowsCommandLineOf(record.pid)) ?? "");
    const env: LaunchEnv = { PATH: "/usr/bin:/bin" };
    try {
      const ps = Bun.spawn(["/bin/ps", "-o", "command=", "-p", String(record.pid)], { env, stdout: "pipe", stderr: "ignore", windowsHide: true });
      return servesIt((await new Response(ps.stdout).text()).trim());
    } catch {
      return "not ours";
    }
  };
  /**
   * An earlier Inbox's shared servers, still running: their sessions go on here. Taken at once, so no start, Stop
   * or Terminal sees them missing; one that does not answer to its own password is let go without a signal.
   */
  const adoptRecorded = () => {
    const keep = new Set<string>();
    const checks: Promise<void>[] = [];
    for (const record of readRecords()) {
      if (!pidAlive(record.pid)) continue;
      const watched = watchPid(record.pid);
      const server = serverRecord({ launchId: "", folder: ctx.homeDir, session: null, log: ctx.log }, record.url, `Basic ${btoa(`opencode:${record.password}`)}`, [], watched);
      const { current, ...kept } = record as SharedRecord & { current?: boolean };
      track(server, kept);
      keep.add(basename(record.watchFile));
      let listed: { sessions?: unknown; launches?: Record<string, { launch?: unknown; folder?: unknown }> } = {};
      try {
        listed = JSON.parse(readFileSync(record.watchFile, "utf8"));
      } catch {}
      for (const session of parseOpenCodeWatchList(JSON.stringify(listed))) {
        const of = listed.launches?.[session];
        if (typeof of?.launch !== "string" || typeof of.folder !== "string" || !existsSync(ctx.launchDir(of.launch))) continue;
        hostOn(server, { id: of.launch, folder: of.folder } as InboxLaunchRecord, session).busyFromPolls = true;
      }
      writeWatchList(server);
      if (current && !shared) shared = server;
      checks.push(
        (async () => {
          const answer = await answersAsOurs(server, record);
          if (answer === "not ours") return watched.forget();
          watched.trust();
          // Ours but not answering (hung): stopped, so a reply continues its sessions on a server that answers.
          if (answer === "hung") {
            // No start may take a server that is stopping.
            if (shared === server) shared = null;
            return void end(server, "close");
          }
          listen(server);
          ctx.log(`opencode: adopted the shared opencode serve at ${record.url} (pid ${record.pid}), ${server.members!.size} session(s)`);
          await Promise.all([...server.members!].map(replayPending));
          retireIfIdle(server);
        })(),
      );
    }
    writeRecords();
    try {
      for (const name of readdirSync(listDir)) {
        if (/^opencode-sessions-[0-9a-f]+\.json/.test(name) && !keep.has(name.replace(/\.(seen|env|watch\..+)$/, ""))) rmSync(join(listDir, name), { force: true });
      }
    } catch {}
    return Promise.all(checks).then(() => undefined);
  };
  let adopted: Promise<void> = Promise.resolve();
  let adopting = false;
  const sharedServer = async (login: Readonly<LaunchEnv>): Promise<SpawnResult> => {
    await adopted;
    const base = openCodeSpawnEnv(login.PATH ? login : ((await ctx.environment()).env as LaunchEnv), dataDirArg(), null, "");
    const path = binOf(await ctx.environment());
    // An update (OpenCode, the plugin) or a changed login env: new sessions go on a new server.
    const key = `${openCodeEnvKey(base)}\n${installedOpenCodePlugin(cacheHome())?.version ?? ""}\n${path ?? ""}`;
    wanted = key;
    if (shared && !shared.exited && shared.envKey === key) return { ok: true, server: shared };
    if (sharing?.key === key) return sharing.result;
    const result = (async (): Promise<SpawnResult> => {
      if (!path) return { ok: false, cancelled: false, missing: true, text: "opencode2 is not on the Inbox's PATH.", output: "opencode2 not found" };
      const password = randomBytes(24).toString("base64url");
      const watchFile = openCodeWatchListFile(ctx.dataDir, randomBytes(6).toString("hex"));
      const env = openCodeSpawnEnv(login.PATH ? login : ((await ctx.environment()).env as LaunchEnv), dataDirArg(), null, password, watchFile);
      const started = await boot({ launchId: "", folder: ctx.homeDir, cwd: ctx.homeDir, session: null, env, password, path, log: ctx.log, spawn: (argv) => detached(argv, { cwd: ctx.homeDir, env } as BootOptions), prepare: (server) => {
        track(server, { pid: server.proc.pid, url: server.url, password, envKey: key, watchFile });
        writeWatchList(server);
      } });
      if (!started.ok) {
        for (const file of [watchFile, openCodeWatchSeenFile(watchFile)]) rmSync(file, { force: true });
        return started;
      }
      const server = started.server;
      if (server.exited) return started;
      // Two boots under different envs: the newest env's is the one later starts use.
      if (!shared || shared.exited || key === wanted) makeCurrent(server);
      return started;
    })().finally(() => {
      if (sharing?.result === result) sharing = null;
    });
    sharing = { key, result };
    return result;
  };
  // A session record on the shared server; one whose server already ended is ended too.
  const register = (h: OpenCodeServer) => {
    const server = h.shared!;
    if (server.exited) {
      h.ending ??= server.ending;
      h.exited = true;
      h.exitCode = server.exitCode;
      h.release?.(server.exitCode ?? 1);
      return;
    }
    server.hosts!.set(h.session!, h);
    procs.set(h.session!, h);
    writeWatchList(server);
  };
  const hostOn = (server: OpenCodeServer, launch: InboxLaunchRecord, session: string | null): OpenCodeServer => {
    let release!: (code: number) => void;
    const ended = new Promise<number>((done) => (release = done));
    const h: OpenCodeServer = { launchId: launch.id, folder: launch.folder, session, proc: server.proc, url: server.url, auth: server.auth, exited: false, exitCode: null, ending: null, busySince: null, openTools: new Set(), itemsSince: Date.now(), stderr: "", ended, events: server.events, hidden: server.hidden, shared: server, release };
    if (!server.exited) server.members!.add(h);
    clearTimeout(idleTimers.get(server));
    idleTimers.delete(server);
    if (session) register(h);
    return h;
  };
  // Until the plugin stops polling it, its last polls would read as the session started again by hand.
  const letGoSeen = async (server: OpenCodeServer, session: string) => {
    const seen = openCodeWatchSeenFile(server.watchFile!);
    const until = Date.now() + LET_GO_MS;
    while (Date.now() < until && !server.exited) {
      let text: string | null = null;
      try {
        text = readFileSync(seen, "utf8");
      } catch {}
      if (text !== null && !parseOpenCodeWatchList(text).includes(session)) return;
      await Bun.sleep(25);
    }
    if (!server.exited) ctx.log(`opencode: the shared server's plugin did not say it let go of ${session} within ${LET_GO_MS} ms`);
  };
  const letGo = (h: OpenCodeServer, why: Ending) => {
    if (h.exited) return;
    const server = h.shared!;
    h.ending ??= why;
    h.exited = true;
    h.exitCode = 0;
    h.busySince = null;
    // Off the server's list, its shells' exits are not heard.
    ctx.steps?.jobsGone(h.launchId);
    permissions?.processEnded(h);
    server.members!.delete(h);
    if (h.session && server.hosts!.get(h.session) === h) server.hosts!.delete(h.session);
    writeWatchList(server);
    h.release?.(0);
    retireIfIdle(server);
    threads?.onChange();
  };

  const end = async (s: OpenCodeServer, why: Ending): Promise<number | null> => {
    if (s.exited) return s.exitCode;
    if (s.shared) {
      // Adopted, its turn state unknown until a turn edge: an interrupt of an idle session changes nothing.
      if (s.session && (s.busySince !== null || s.busyFromPolls) && why !== "close") await call(s, "POST", `/api/session/${s.session}/interrupt`, {}, STOP_MS).catch(() => undefined);
      letGo(s, why);
      if (s.session && why !== "close") await letGoSeen(s.shared, s.session);
      return 0;
    }
    s.ending ??= why;
    if (s.session && s.busySince !== null) await call(s, "POST", `/api/session/${s.session}/interrupt`, {}, STOP_MS).catch(() => undefined);
    s.proc.kill("SIGTERM");
    const code = await Promise.race([s.ended, Bun.sleep(STOP_MS).then(() => null)]);
    if (code !== null) return code;
    s.proc.kill("SIGKILL");
    return Promise.race([s.ended, Bun.sleep(2_000).then(() => null)]);
  };

  const sessionModel = async (s: OpenCodeServer, launch: InboxLaunchRecord) => {
    if (!launch.model && !launch.effort) return null;
    if (launch.model) return openCodeSessionModel(launch.model, launch.effort);
    const fallback = await json<{ data?: { providerID?: string; id?: string } }>(s, "GET", "/api/model/default").catch(() => null);
    return openCodeSessionModel(fallback?.data?.providerID && fallback.data.id ? `${fallback.data.providerID}/${fallback.data.id}` : undefined, launch.effort);
  };

  type ResumeResult = LaunchHostResult & { failure: { code: "untrusted" | "failed"; text: string } | null };
  const nothing = (text: string): ResumeResult => ({ exitCode: 0, text, failure: null });

  /** OpenCode's session for a launch, on a server made for it: `start` keeps that server, `rexCommand` ends it. */
  // `unwatched`: Rex's tab runs it, not the shared server.
  const makeSession = async (launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; unwatched?: boolean }): Promise<{ ok: true; session: string; server: OpenCodeServer } | ({ ok: false } & LaunchStartFailure)> => {
    const sharing = sharesNow();
    const result = sharing ? await sharedServer(input.login) : await spawnServer(launch, null, input.login, () => false);
    if (!result.ok) {
      ctx.startLog(launch.id, result.output);
      return { ok: false as const, code: result.missing ? ("missing" as const) : ("failed" as const), text: result.text };
    }
    const s = sharing ? hostOn(result.server, launch, null) : result.server;
    if (sharing) ctx.startLog(launch.id, `on the shared opencode serve at ${s.url}`);
    const failed = async (text: string) => {
      await end(s, "close");
      return { ok: false as const, code: "failed" as const, text: openCodeCause(text) };
    };
    const model = await sessionModel(s, launch);
    if (launch.model && !model) return failed("OpenCode takes a model as provider/model, such as opencode/big-pickle");
    // OpenCode's own agent (build, plan, …) as picked beside the model; absent, OpenCode's default.
    const agent = inboxLaunchTokenOk(launch.primary_agent) ? launch.primary_agent : null;
    // OpenCode's own reason when it makes none (its error's words, or the request's), for the line.
    let said = "";
    const shownAs = { home: ctx.homeDir, hidden: s.hidden };
    const created = await call(s, "POST", "/api/session", {
      location: { directory: launch.folder },
      title: input.name.trim() || "Inbox",
      ...(model ? { model } : {}),
      ...(agent ? { agent } : {}),
      ...openCodeAlsoFolders(launch.also_folders ?? []),
    })
      .then(async (response) => {
        const text = await response.text();
        if (!response.ok) {
          ctx.startLog(launch.id, `POST /api/session answered ${response.status}: ${text.slice(0, 300)}`);
          said = openCodeReason(text, shownAs);
          return null;
        }
        try {
          return (text ? JSON.parse(text) : null) as { data?: { id?: unknown } } | null;
        } catch {
          ctx.startLog(launch.id, `POST /api/session answered ${response.status}, not JSON: ${text.slice(0, 300)}`);
          return null;
        }
      })
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        ctx.startLog(launch.id, `POST /api/session: ${text}`);
        said = openCodeReason(text, shownAs);
        return null;
      });
    const session = created?.data?.id;
    if (!openCodeSessionIdOk(session)) return failed(said ? `OpenCode did not make a session: ${said}` : "OpenCode did not make a session");
    s.session = session;
    if (s.shared && !input.unwatched) register(s);
    ctx.startLog(launch.id, `session ${session}${model ? ` on ${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}` : ""}${agent ? `, agent ${agent}` : ""}`);
    return { ok: true as const, session, server: s };
  };

  let binName = "opencode2";
  let choiceKey: string | null = null;
  /**
   * The env of the last login read this host had (any login read the Inbox made, `loginRead`; a start's; a resume's; or
   * its own): list reads reuse it, so they don't run the person's login shell (their rc files) for each read. Memory
   * only, never written. A stand-in from a shell that did not answer (`LOGIN_ENV_FALLBACKS`) is never held as it.
   */
  let heldLogin: LaunchEnv | null = null;
  let listLoginTriedAt: number | null = null;
  let listLoginTry: Promise<void> | null = null;
  const holdLogin = (login: Readonly<LaunchEnv>) => {
    if (login.PATH && !LOGIN_ENV_FALLBACKS.has(login)) heldLogin = { ...login };
  };
  /** One login read for the lists, shared with any under way, at most every 5 minutes; null when none may start. */
  const listLogin = (): Promise<void> | null => {
    if (listLoginTry) return listLoginTry;
    if (listLoginTriedAt !== null && Date.now() - listLoginTriedAt < LIST_LOGIN_AGAIN_MS) return null;
    listLoginTriedAt = Date.now();
    listLoginTry = ctx
      .loginEnv()
      .then(holdLogin, () => {})
      .finally(() => {
        listLoginTry = null;
      });
    return listLoginTry;
  };
  type ListSource = { env: LaunchEnv; from: "held" | "names" | "plain" };
  /**
   * The env a list read starts from, and which it is (part of the cache key, so getting the full login env reads the
   * lists once again). A login env this host holds. Else, once a login read finished (it held nothing: the shell did
   * not answer), the Inbox's env with the login PATH and the names this host keeps, while one login read runs in the
   * background (never waited on here). Else, before any login read finished, one login read (shared with compose's
   * read ahead, which a Send waits on anyway), then the Inbox's env if it gave nothing to hold.
   */
  const listSource = async (): Promise<ListSource> => {
    if (heldLogin) return { env: heldLogin, from: "held" };
    const plain = (await ctx.environment()).env as LaunchEnv;
    const shell = ctx.shell();
    if (shell) {
      void listLogin();
      return { env: { ...plain, ...Object.fromEntries(OPENCODE_SHELL_NAMES.flatMap((name) => (shell[name] === undefined ? [] : [[name, shell[name]!]]))) }, from: "names" };
    }
    await listLogin();
    return heldLogin ? { env: heldLogin, from: "held" } : { env: plain, from: "plain" };
  };
  /** The source `choices` keyed its read on, so the read runs with the env its key came from. */
  let listFrom: LaunchEnv | null = null;
  /** The key `choices` asked the lists with, so the default read beside them is kept for it (`noteDefault`). */
  let listKeyAsked: string | null = null;
  /**
   * OpenCode's own default (`GET /api/model/default`) for a list key: read beside the lists (`choiceLists`), or by a
   * read of its own when that one brought none (`homeDefaultOf`).
   */
  let homeDefault: { key: string; model: string | null; reading: boolean; at: number; times: number } | null = null;
  /**
   * The list reads (the models with the agents, then the default) run one at a time, in the order asked: each is a
   * whole OpenCode start with the person's plugins, and several at once can slow each other past their limit. Each
   * takes the env its key came from (`listFrom`) when it is asked, not when its turn comes.
   */
  let listTurn: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(read: () => Promise<T>): Promise<T> => {
    const turn = listTurn.then(read);
    listTurn = turn.catch(() => undefined);
    return turn;
  };
  /**
   * OpenCode's three lists (its models, its agents, its default) from one short-lived `opencode2 serve` in the home
   * folder, for `listMs` (`readOpenCodeListsOnServer`). The Inbox closing ends it (`close`). The first read also
   * sweeps the list files an older Inbox's reads (`--standalone api` into a file) left behind.
   */
  let listSwept = false;
  const listReads = new Set<AbortController>();
  /** Set by `close`: a read still queued in `oneAtATime` starts no server. */
  let closed = false;
  const listRead = async (e: AgentEnvironment, bin: string, env: LaunchEnv): Promise<OpenCodeListAnswers> => {
    if (closed) return { models: { failed: "timeout" }, agents: null, defaultModel: null };
    if (!listSwept) {
      listSwept = true;
      sweepOpenCodeListLeftovers(join(inboxDir(ctx.dataDir), "launch"));
    }
    const stop = new AbortController();
    listReads.add(stop);
    try {
      return await readOpenCodeListsOnServer(e, { bin, cwd: ctx.homeDir, env, limitMs: listMs, signal: stop.signal, outputCap: OPENCODE_LIST_OUTPUT_CAP });
    } finally {
      listReads.delete(stop);
    }
  };
  /** The default read beside a list read, for the key that read was asked with (`homeDefaultOf` takes it). */
  const noteDefault = (key: string, text: string | null) => {
    let model: string | null = null;
    try {
      model = text === null ? null : parseOpenCodeDefaultModel(JSON.parse(text));
    } catch {}
    const times = homeDefault?.key === key ? homeDefault.times : 0;
    homeDefault = { key, model, reading: false, at: Date.now(), times: model ? 0 : times + 1 };
  };
  const choiceLists = launchChoiceCache(() => {
    const from = listFrom;
    const key = listKeyAsked;
    // The default comes with this read: a default asked for this key meanwhile waits for it, never a read of its own.
    if (key !== null && !(homeDefault?.key === key && homeDefault.model)) homeDefault = { key, model: null, reading: true, at: 0, times: homeDefault?.key === key ? homeDefault.times : 0 };
    return oneAtATime(async () => {
      let defaultText: string | null = null;
      try {
        const e = await ctx.environment();
        const path = binOf(e);
        if (!path) return openCodeUnread("missing");
        // Read with the login env, filtered (`openCodeListEnv`): the keys and OPENCODE_CONFIG it sets decide which
        // providers OpenCode lists.
        const env = openCodeListEnv(from ?? (await listSource()).env);
        // The models, OpenCode's own agents (build, plan, …) a session can start as, and its default, from one server:
        // an agent list that can't be read leaves no Agent column, never the models.
        const read = await listRead(e, path, env);
        defaultText = read.defaultModel;
        if ("failed" in read.models) return openCodeUnread(read.models.failed);
        let answer: unknown;
        try {
          answer = JSON.parse(read.models.text);
        } catch {
          return openCodeUnread("unreadable");
        }
        if (!Array.isArray((answer as { data?: unknown } | null)?.data)) return openCodeUnread("unreadable");
        const models = parseOpenCodeModels(answer);
        if (!models) return openCodeUnread("empty");
        let primary: string[] | null = null;
        try {
          primary = read.agents === null ? null : parseOpenCodeAgents(JSON.parse(read.agents));
        } catch {}
        return primary && primary.length > 0 ? { ...models, primary_agents: primary } : models;
      } finally {
        if (key !== null && homeDefault?.key === key && homeDefault.reading) noteDefault(key, defaultText);
      }
    });
  }, Date.now, { failedAgainMs: LIST_FAILED_AGAIN_MS, failedAgainMaxMs: LIST_FAILED_AGAIN_MAX_MS, binaryOf: (key) => key.slice(0, key.indexOf(LIST_KEY_CUT)) });

  /**
   * OpenCode's own default (`GET /api/model/default`), read in the HOME folder only, on the same server as the lists
   * (`choiceLists` keeps it for its key): never in a project, whose config and plugins OpenCode would load (a project's
   * own `model` is read as data, `openCodeProjectModel`). One per list key: a new key (a config or sign-in change)
   * reads it again. Not waited on here (the list read waits up to 1 s for it): undefined while it reads, null after a read that brought none, which is tried
   * again by a read of its own (after the lists: `oneAtATime`) after the list's backoff (15 s, doubled up to 5
   * minutes; a new key starts over).
   */
  const homeDefaultOf = (listKey: string): string | null | undefined => {
    const kept = homeDefault?.key === listKey ? homeDefault : null;
    if (kept?.reading) return undefined;
    if (kept?.model) return kept.model;
    if (kept && Date.now() - kept.at < Math.min(LIST_FAILED_AGAIN_MAX_MS, LIST_FAILED_AGAIN_MS * 2 ** (kept.times - 1))) return null;
    const entry = { key: listKey, model: null as string | null, reading: true, at: 0, times: kept?.times ?? 0 };
    homeDefault = entry;
    const from = listFrom;
    void oneAtATime(async () => {
      try {
        const e = await ctx.environment();
        const path = binOf(e);
        if (!path) return;
        const env = openCodeListEnv(from ?? (await listSource()).env);
        const read = await listRead(e, path, env);
        if (read.defaultModel !== null) entry.model = parseOpenCodeDefaultModel(JSON.parse(read.defaultModel));
      } catch {
        entry.model = null;
      } finally {
        entry.reading = false;
        entry.at = Date.now();
        entry.times = entry.model ? 0 : entry.times + 1;
      }
    });
    return undefined;
  };

  // Once everything it uses is defined.
  adopting = true;
  adopted = adoptRecorded()
    .catch((error) => ctx.log(`opencode: could not adopt the shared servers: ${error instanceof Error ? error.message : String(error)}`))
    .finally(() => (adopting = false));
  return {
    agent: OPENCODE,
    name: OPENCODE_NAME,
    shellNames: OPENCODE_SHELL_NAMES,

    async available(): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = binOf(e);
      if (!path) return { ok: false, missing: true, reason: "opencode2 is not on the Inbox's PATH", code: "missing" };
      if (!openCodePluginInstalled(e)) return { ok: false, missing: false, reason: "Plannotator's OpenCode plugin is not installed (opencode2 plugin add @plannotator/opencode)", code: "plugin_off" };
      const version = parseOpenCodeVersion((await agentVersionRun(e, path, { timeoutMs: 10_000 })).stdout);
      if (!version || !versionAtLeast(version, OPENCODE_LAUNCH_MIN_VERSION)) return { ok: false, missing: false, reason: `OpenCode ${version ?? "?"} is older than ${OPENCODE_LAUNCH_MIN_VERSION}`, code: "too_old" };
      const plugin = installedOpenCodePlugin(cacheHome());
      if (plugin && !plugin.launches) return { ok: false, missing: false, reason: `Plannotator's OpenCode plugin ${plugin.version} can't start sessions from the Inbox; update it (${OPENCODE_PLUGIN_UPDATE})`, code: "too_old" };
      binName = basename(path);
      choiceKey = `${path}@${version}`;
      return { ok: true, version };
    },

    /** Every login read the Inbox makes: held for the list reads (not a shell that did not answer). */
    loginRead: holdLogin,

    /**
     * Its usage read: the list reads' binary and env (`listSource`, filtered by `openCodeListEnv`), so it reads the
     * profile a session uses, in the home folder (no project's config or plugins). Never in the list reads' turn: the
     * models the message box waits for go first (the person, 2026-12-14). One at a time is the reader's own
     * (inbox-opencode-usage.ts). Never killed before `hardLimitMs`: OpenCode may be renewing its login.
     */
    async usageRun(hardLimitMs: number) {
      const e = await ctx.environment();
      const bin = binOf(e);
      if (!bin) return null;
      const env = openCodeListEnv((await listSource()).env);
      return runUntilExit([bin, ...OPENCODE_USAGE_ARGS], env, hardLimitMs, { cwd: runFolder(e), platform: e.platform, which: e.which });
    },
    choicesWhileReading: OPENCODE_CHOICES_READING,

    // The key: the binary (path@version), which env the read starts from, and OpenCode's config and sign-in files'
    // stamps, found with that same env. A provider added or signed in to shows on the next read, with no Inbox restart.
    // `defaultIn`: the folder To names (null: the home folder, as for a scratch folder not made yet); absent, no
    // default is named. A project's own `model` is read from its config files as data (nothing of it runs); else, or
    // for the home folder, OpenCode's default read in the home folder, on the list read's server (a second at most).
    async choices(options: { defaultIn?: string | null } = {}) {
      if (choiceKey === null) return choiceLists(null);
      const key = choiceKey;
      const source = await listSource();
      listFrom = source.env;
      const listKey = [key, source.from, openCodeListStamp(createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env: source.env }))].join(LIST_KEY_CUT);
      const own: OpenCodeProjectModel | null = typeof options.defaultIn === "string" ? ((await askFolders([options.defaultIn])) ? { kind: "unsure" } : openCodeProjectModel(options.defaultIn, ctx.homeDir, { configContent: !!source.env.OPENCODE_CONFIG_CONTENT?.trim() })) : null;
      const fromHome = options.defaultIn === null || own?.kind === "none";
      // The list's read is asked first and brings the default with it; a default read of its own goes after it.
      listKeyAsked = listKey;
      const listing = choiceLists(listKey);
      if (fromHome) homeDefaultOf(listKey);
      const lists = await listing;
      if (!lists || lists.unread || options.defaultIn === undefined) return lists;
      const model = own?.kind === "model" ? own.model : fromHome ? homeDefaultOf(listKey) : null;
      return model ? { ...lists, default_model: model } : lists;
    },

    /** Settings → Agents' full permissions switch, once the person turned it on: every ask of the session is allowed once, with no card. */
    startOf: () => launchSettingStartOf(ctx),
    trusts: () => true,

    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv }) {
      await adopted;
      holdLogin(input.login);
      const made = await makeSession(launch, input);
      if (!made.ok) return made;
      procs.set(made.session, made.server);
      return { ok: true as const, session: made.session, ref: made.session };
    },

    /**
     * Start in Rex: OpenCode's session is made as for `start` (its id exists only once a server makes it), that
     * server ends, and the tab runs OpenCode's own terminal UI on it, as Open in Terminal does. The plugin there
     * connects as that session at its start and takes the root as its first turn. `resume`: the same session again
     * (`fresh` changes nothing: the session exists from `makeSession` whether or not it took a turn).
     */
    async rexCommand(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; resume: boolean; fresh?: boolean }) {
      await adopted;
      holdLogin(input.login);
      let session = input.resume ? (launch.session_ref ?? "") : "";
      if (!session) {
        const made = await makeSession(launch, { ...input, unwatched: true });
        if (!made.ok) return made;
        await end(made.server, "close");
        session = made.session;
      }
      // Its name as found now (an Inbox just restarted has not checked it yet: `opencode2`, or OpenCode 2 as `opencode`).
      const found = binOf(await ctx.environment());
      if (found) binName = basename(found);
      // Full permissions: OpenCode's own `--auto` allows what its rules do not deny, as the Inbox does for its background server.
      const dataDir = dataDirArg();
      const command = ctx.platform === "win32"
        ? powerShellInFolder(launch.folder, `$env:PLANNOTATOR_INBOX_TOOL = '1'; $env:${OPENCODE_LAUNCH_SESSION_ENV} = ${powerShellLiteral(session)}; ${dataDir ? `$env:PLANNOTATOR_DATA_DIR = ${powerShellLiteral(dataDir)}; ` : ""}${binName.replace(/\.(?:exe|cmd|ps1)$/i, "")} --standalone${launch.full_permissions === true ? " --auto" : ""} --session ${powerShellQuote(session)}`)
        : `cd ${shellQuote(launch.folder)} && exec env ${openCodeTerminalRun(binName, session, dataDir, launch.full_permissions === true)}`;
      ctx.startLog(launch.id, `rex: ${command}`);
      return { ok: true as const, session, ref: session, command };
    },

    async sessions() {
      return (ref: string) => {
        const s = procs.get(ref);
        if (!s) return "absent" as const;
        return s.exited ? { status: null, state: "stopped", waitingFor: null } : { status: s.busySince !== null ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    live(session: string): LaunchLive | null {
      const polled = ctx.bridge.runStateOf(session);
      const s = running(session);
      if (!polled || !s) return polled;
      return { ...polled, ...(s.busyFromPolls ? {} : { busy: s.busySince !== null, busySince: s.busySince }), ...((s.shared ?? s).hearing ? { lastOutputAt: s.outputAt ?? null, callOpen: s.openTools.size > 0 } : {}) };
    },

    /** The failure its last turn's `session.execution.failed` said (its note is already in the thread). */
    turnError(_launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      return running(session)?.failed ?? null;
    },

    /** Any OpenCode session resumes as itself: `opencode serve` with its id, and the plugin there watches it. */
    adopts: (session: string) => openCodeSessionIdOk(session),

    async resume(launch: InboxLaunchRecord): Promise<ResumeResult> {
      await adopted;
      const session = launch.session_ref!;
      if (spawning.has(session)) return nothing("starting already");
      const old = running(session);
      if (old && ctx.bridge.runStateOf(session)) return nothing("already running here");
      let finish!: () => void;
      const mark: Spawning = { cancel: null, done: new Promise<void>((done) => (finish = done)) };
      spawning.set(session, mark);
      try {
        if (old) await end(old, "restart");
        const login = await ctx.loginEnv().catch((): LaunchEnv => ({}));
        holdLogin(login);
        if (mark.cancel) return nothing("cancelled during the restart: nothing started");
        const sharing = sharesNow();
        const result = sharing ? await sharedServer(login) : await spawnServer(launch, session, login, () => mark.cancel !== null);
        if (sharing && result.ok && mark.cancel) retireIfIdle(result.server);
        if (sharing && result.ok && !mark.cancel) {
          hostOn(result.server, launch, session);
          ctx.startLog(launch.id, `session ${session} on the shared opencode serve at ${result.server.url}`);
        }
        if (mark.cancel) {
          const s = running(session);
          if (s) await end(s, mark.cancel);
          return nothing(`cancelled during the restart: ${s ? "ended as it came up" : "nothing started"}`);
        }
        if (!result.ok) return { exitCode: 1, text: result.output, failure: { code: "failed", text: result.text } };
        const s = running(session);
        if (s) await refreshAlsoFolders(s, launch, session);
        return nothing(`opencode serve, session ${session}: ready`);
      } finally {
        spawning.delete(session);
        finish();
      }
    },

    async stop(ref: string): Promise<LaunchHostResult> {
      await adopted;
      const mark = spawning.get(ref);
      if (mark) mark.cancel = "stop";
      const s = running(ref);
      const code = s ? await end(s, "stop") : null;
      if (mark) {
        await mark.done;
        return { exitCode: 0, text: "stopped during a restart: nothing left running" };
      }
      if (!s) return { exitCode: 0, text: "not running in this Inbox" };
      return { exitCode: code ?? 1, text: code === null ? "did not end; killed" : `ended ${code}` };
    },
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: "OpenCode keeps its own sessions" }),
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: "OpenCode keeps its sessions in its own database" }),

    attach(launch: InboxLaunchRecord): string | null {
      const session = launch.session_ref;
      const s = session ? running(session) : undefined;
      if (s?.shared) return watchCommand(s);
      if (!session || s || spawning.has(session)) return null;
      return openCodeAttachCommand(binName, launch.folder, session, dataDirArg(), ctx.platform);
    },
    terminal(launch: InboxLaunchRecord): string {
      const session = launch.session_ref;
      if (!session) return windows ? powerShellInFolder(launch.folder, binName) : `cd ${shellQuote(launch.folder)} && ${binName}`;
      const watching = running(session);
      // On the shared server the Inbox goes on: Terminal watches beside it, nothing is handed over.
      if (watching?.shared) return watchCommand(watching, true);
      const mark = spawning.get(session);
      if (mark && mark.cancel === null) mark.cancel = "handoff";
      const s = running(session);
      const attach = openCodeAttachCommand(binName, launch.folder, session, dataDirArg(), ctx.platform);
      if (!s) return attach;
      void end(s, "handoff");
      if (windows) return powerShellOnceEnded(s.proc.pid, attach);
      return openCodeHandoffCommand(binName, launch.folder, session, s.proc.pid, dataDirArg());
    },

    processEnded(ref: string): boolean {
      return !running(ref) && !spawning.has(ref);
    },

    permissions(context: LaunchPermissionContext) {
      threads = context;
      permissions = createOpenCodePermissions({
        ...context,
        log: context.log ?? ctx.log,
        respond: async (target, requestID, decision) => {
          const s = target as OpenCodeServer;
          if (s.exited || !s.session) return false;
          const answer = await call(s, "POST", `/api/session/${s.session}/permission/${encodeURIComponent(requestID)}/reply`, { decision }).catch(() => null);
          return !!answer?.ok;
        },
        tell: (target, text) => {
          const s = target as OpenCodeServer;
          if (!s.exited && s.session) void call(s, "POST", `/api/session/${s.session}/prompt`, { text }).catch(() => undefined);
        },
        settling: () => adopting,
      });
      return permissions;
    },

    stoppedNote(launch: InboxLaunchRecord): string | null {
      const session = launch.session_ref;
      if (!session) return null;
      const s = procs.get(session);
      if (s?.exited && s.ending === null) return `OpenCode ended on its own (exit ${s.exitCode ?? "unknown"}). Your reply continues it.`;
      if (s?.exited && s.ending === "handoff") return "It was opened in Terminal. Your reply continues it here once OpenCode there has quit.";
      return OPENCODE_STOPPED_NOTE;
    },

    close() {
      closed = true;
      for (const read of listReads) read.abort();
      for (const mark of spawning.values()) mark.cancel = "stop";
      for (const timer of idleTimers.values()) clearTimeout(timer);
      for (const s of new Set([...procs.values(), ...serving])) {
        if (s.exited) continue;
        // A shared server with sessions outlives this Inbox, with them: the next one adopts them.
        if (s.shared || (s.hosts && (s.members!.size > 0 || watchersOf(s) > 0))) {
          s.events.abort();
          continue;
        }
        s.ending ??= "close";
        s.proc.kill("SIGTERM");
        const timer = setTimeout(() => {
          if (!s.exited) s.proc.kill("SIGKILL");
        }, 2_000);
        (timer as { unref?: () => void }).unref?.();
      }
    },
  } satisfies LaunchHost;
}
