/**
 * Codex as a `LaunchHost` (inbox-launch-host.ts): "New Codex session" in compose's To.
 *
 * Pi's pattern (inbox-launch-pi.ts): the Inbox owns the process. One `codex app-server` per launched thread, in its
 * folder, speaking JSON-RPC over stdio, as Ask AI, voice and T3 Code do. It runs with the person's own Codex: their
 * login env through the launch filter, so their `CODEX_HOME`, `config.toml`, login, model, sandbox and approval
 * policy (nothing of theirs goes on argv or on the thread: `thread/start` gets the folder only). **A launched Codex
 * thread runs only while the Inbox runs**: Stop, Delete and an Inbox exit end the process (Codex writes its rollout
 * as it goes), and a reply starts a new app-server that `thread/resume`s the thread before the reply goes in.
 *
 * - Start: `initialize`, `account/read` (no login: the start fails with how to sign in), `thread/start { cwd }`,
 *   `thread/name/set`. No first turn: the engine moves the root to the thread, and the Codex wake hands it over.
 * - Turns: the Codex wake asks the engine's `deliver` before `codex queue` (inbox-codex-wake.ts); this host puts the
 *   wake text in as `turn/start`. During a turn, Codex steers the text into it (answering that turn's id) and keeps
 *   it in memory until the turn's next model call; an older Codex queues a turn after it, and one that refuses it gets
 *   `turn/steer`. Either way it dies with the app-server, so the wake's reply is delivered only once Codex shows it.
 * - Stop: `turn/interrupt` only while a turn runs (5 s at most), then stdin closes (SIGTERM after 5 s).
 * - The Inbox tools: the person's own `plannotator-inbox` MCP entry in Codex's config (the way any Codex session
 *   gets them), pointed at this Inbox's data dir when it is not the default. Codex starts MCP servers with a clean
 *   env, so that goes in as a `config` override on the thread, not only in the process env.
 * - Approvals (command, one-file patch, more access) come to the thread's permission card
 *   (inbox-launch-codex-permission.ts). Codex's other questions (`item/tool/requestUserInput`, an MCP form) are
 *   answered Cancel with one note in the thread, as Pi's dialogs are.
 * - A turn that fails (`turn/completed` with `status: "failed"`, a refused model or an expired login) answers
 *   nothing through the Inbox, so the host posts Codex's own error as one note in the thread.
 * - Trust: Codex writes `trust_level = "trusted"` into the person's `config.toml` when `thread/start` runs in a
 *   folder with no trust entry and their sandbox can write it. The Inbox never lets a launch change that file: such
 *   a folder's trust is passed in memory (`config.projects`), as Codex would have written it (PR #2407's finding).
 *
 * How a launched Codex learns it was launched (the launched-agent start note, in progress): its first turn is the
 * shared wake text (`inboxWakeText` through the wake's `commandOf`), so a note added there reaches Codex too; this
 * host sends that text as it is and adds nothing of its own.
 */

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { INBOX_CODEX_HOST, INBOX_CODEX_NAME, INBOX_CODEX_QUEUE_MIN_VERSION, parseCodexCliVersion, type InboxLaunchRecord, InboxMessage } from "@plannotator/core/inbox-types";
import { codexThreadChoice, parseCodexModels } from "@plannotator/core/inbox-launch-choice";
import { readAgentFile } from "./agent-files";
import { closeChildInput, writeToChild, type ChildInput } from "./child-input";
import { agentVersionRun, codexHome, createAgentEnvironmentFor, INBOX_MCP_SERVER_NAME, type AgentEnvironment } from "./inbox-agents";
import { powerShellInFolder, powerShellOnceEnded, powerShellQuote } from "./inbox-launch-windows";
import { killLaunchChild, launchCliArgv } from "./inbox-launch-windows-cli";
import { LAUNCH_CHOICES_RUN_MS, launchChoiceCache, type LaunchChoiceLists } from "./inbox-launch-choice";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { codexFullParams, codexFullRefusedNote, codexInboxToolElicitation, codexInboxToolsConfig, CODEX_ELICITATION_ACCEPT } from "./inbox-launch-codex-full";
import { createCodexPermissions, CODEX_APPROVALS } from "./inbox-launch-codex-permission";
import { createInboxCodexAccount } from "./inbox-codex-account";
import { boatStartLasts, boatStartWords, type BoatSeat } from "./inbox-launch-boat";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { acpTurnProcessGone, clearAcpTurn, markAcpTurn, takeAcpTurn, type AcpTurnRecord } from "./inbox-launch-acp-cut";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { postTurnWords } from "./inbox-turn-words";
import { LAUNCH_TURN_ERROR_MAX, launchDataDirArg, launchNoteText, launchSettingStartOf, launchTurnErrorNote, writeLaunchNote, type LaunchAvailability, type LaunchChild, type LaunchHostDelivery, type LaunchHost, type LaunchHostContext, type LaunchHostResult, type LaunchLive, type LaunchPermissionContext, type LaunchTurnError, type LaunchTurnText } from "./inbox-launch-host";
import { codexContextOf } from "./inbox-host-facts";
import { mayHold, sameConversationStore, sawConversation } from "./inbox-launch-conversation";

/** The first Codex CLI a launch starts: the Codex wake's floor (`codex queue`), so every Codex reply path is there. */
export const CODEX_LAUNCH_MIN_VERSION = INBOX_CODEX_QUEUE_MIN_VERSION;
/** The run line's cause when Codex has no login (Codex's own `account/read`, or `codex login status`). */
export const CODEX_SIGNED_OUT = "Codex isn't signed in. Run codex login in Terminal, then try again.";
/** On boat the sign-in is the person's boat account's, which boat puts on each of their machines. */
export const CODEX_SIGNED_OUT_ON_BOAT = "Codex isn't signed in on boat. Sign in to ChatGPT under Agents & Proxying on boat.dev, then try again.";
/** Codex's refusal to resume a thread whose rollout it does not have. */
type StartCode = "failed" | "lasting" | "lost" | "gone";
const NO_THREAD = /no rollout found|thread not found/i;
/** Whether a file of `thread` may be in this Codex home, archived too (`sessions/<year>/<month>/<day>/`). */
function codexRolloutIn(home: string, thread: string): boolean {
  const has = (folder: string) => mayHold(join(home, folder), (name) => name.includes(thread), 4);
  if (has("sessions")) return true;
  try {
    lstatSync(join(home, "archived_sessions"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
  }
  return has("archived_sessions");
}
/** The run line's cause when another Codex holds the thread (Codex's "active writer" refusal). */
export const CODEX_HELD_ELSEWHERE = "This Codex thread is open in another Codex. Quit it there, then try again.";
/** The stopped line's words (`stoppedNote`) when this Inbox never ran the thread's app-server (it was restarted). */
export const CODEX_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";

/** Items that are the agent's words, reasoning or the person's echo: an open one is not a call that may run long. */
const CODEX_TALK_ITEMS: ReadonlySet<unknown> = new Set(["userMessage", "agentMessage", "reasoning"]);

/** How long a new app-server may take to answer `initialize`, and each start step after it. */
const READY_MS = 30_000;
/** One request's answer (a turn's own work comes as notifications). */
const REQUEST_MS = 30_000;
/** `turn/interrupt` answers once the turn has stopped: Stop waits this long at most. */
const INTERRUPT_MS = 5_000;
/** How long Stop waits for the process to end after its stdin closed, before it signals it. */
const STOP_MS = 5_000;
/** The longest question title a Cancel note quotes. */
const NOTE_TITLE_MAX = 80;
/** The longest line the app-server may write (a turn's whole command output can be one line): past it, the process is ended. */
const LINE_MAX = 64 * 1024 * 1024;
/** Maximum byte size read for a project `.codex/config.toml` layer (matches Claude's project cap). */
export const CODEX_PROJECT_CONFIG_MAX_BYTES = 256 * 1024;

// ── Pure helpers (unit-tested) ──

/** A cause as the line shows it after "Codex didn't start.": one line, ending in a period. */
export function codexCause(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return !line ? "" : /[.!?]$/.test(line) ? line : `${line}.`;
}

/**
 * The app-server's env: the login env through the launch filter, without the markers of a Codex session the Inbox
 * itself may run in (its thread and sandbox), and this Inbox's data dir when not the default. Never a `CODEX_HOME`
 * of the Inbox's own: the person's (from their login shell) or none, so Codex finds its own.
 */
export function codexSpawnEnv(login: Readonly<LaunchEnv>, dataDir: string | null): LaunchEnv {
  const env = Object.fromEntries(Object.entries(launchSpawnEnv(login)).filter(([name]) => name !== "CODEX_THREAD_ID" && !name.startsWith("CODEX_SANDBOX")));
  return { ...env, ...(dataDir ? { PLANNOTATOR_DATA_DIR: dataDir } : {}) };
}

/** What Copy attach command copies: the thread, opened in Codex's own terminal UI in its folder. */
export function codexAttachCommand(folder: string, thread: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellInFolder(folder, `codex resume ${powerShellQuote(thread)}`);
  return `cd ${shellQuote(folder)} && codex resume ${shellQuote(thread)}`;
}

/** Open in Terminal while the Inbox's app-server `pid` runs: it waits for that process to end, so one Codex writes the thread. */
export function codexHandoffCommand(folder: string, thread: string, pid: number): string {
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; codex resume ${shellQuote(thread)}`)}`;
}

/** `account/read`'s answer: signed in, or Codex says it needs a login it does not have. Anything else is believed. */
export function codexSignedOut(result: unknown): boolean {
  const read = (result ?? {}) as { account?: unknown; requiresOpenaiAuth?: unknown };
  return (read.account === null || read.account === undefined) && read.requiresOpenaiAuth === true;
}

/** `codex login status`: signed out only when it says so plainly (exit 1 and "Not logged in"); anything else is believed. */
export function codexLoginStatusSignedOut(result: { exitCode: number; stdout: string; stderr: string }): boolean {
  return result.exitCode === 1 && /\bnot logged in\b/i.test(`${result.stderr}\n${result.stdout}`);
}

/** The `codex` a process ran, as the host's `available()` check found it: its resolved path and `--version`. */
export interface CodexRan {
  path: string;
  version: string | null;
  /** The file it was started from (`codexFileOf`), to tell an upgrade in place; null: not read. */
  file?: string | null;
}

/** Which file a `codex` path is now: its real path and what changes when an upgrade replaces it. Null: not there. */
function codexFileOf(path: string): string | null {
  try {
    const real = realpathSync(path);
    const at = statSync(real);
    return `${real} ${at.ino} ${at.size} ${at.mtimeMs}`;
  } catch {
    return null;
  }
}

/** The server's refusal of a model the running Codex does not support ("The '<model>' model is not supported when …"). */
const CODEX_MODEL_REFUSED = /\bmodel is not supported\b/i;

/**
 * The thread note for a turn that failed: Codex's own words, one line. A model refusal says which Codex the Inbox ran
 * (a newer one may support that model), after the quoted words and whole, only when both its path and version are known.
 */
export function codexTurnErrorNote(error: string, ran: CodexRan | null = null): string {
  const note = launchTurnErrorNote("Codex", error);
  if (!ran?.version || !CODEX_MODEL_REFUSED.test(error) || [...ran.path].length > LAUNCH_TURN_ERROR_MAX) return note;
  const path = launchNoteText(ran.path, LAUNCH_TURN_ERROR_MAX);
  if (!path) return note;
  return `${note}${/[.!?…]$/.test(note) ? "" : "."} The Inbox ran Codex ${ran.version} from ${path}; a newer Codex may support this model.`;
}

/** The thread note for a question the Inbox answered Cancel. */
export function codexQuestionNote(title: unknown): string {
  const shown = launchNoteText(title, NOTE_TITLE_MAX);
  return shown ? `Codex asked something the Inbox can't show yet (“${shown}”); answered Cancel.` : "Codex asked something the Inbox can't show yet; answered Cancel.";
}

/**
 * Whether Codex itself would write a folder's trust for this thread (thread_processor.rs: only when the effective
 * permissions can write the folder): the person's `sandbox_mode` (their selected `profile`'s first) being
 * `workspace-write` or `danger-full-access`. Unset is `read-only`, which writes nothing. A named
 * `default_permissions` profile is not read here: no trust is passed, and Codex decides as in its own TUI.
 */
export function codexWritesTrust(configText: string | null): boolean {
  let parsed: Record<string, any> = {};
  try {
    parsed = configText ? (Bun.TOML.parse(configText) as Record<string, any>) : {};
  } catch {
    return false;
  }
  const profile = typeof parsed.profile === "string" ? parsed.profiles?.[parsed.profile] : undefined;
  if ((profile && profile.default_permissions !== undefined) || parsed.default_permissions !== undefined) return false;
  const mode = profile?.sandbox_mode ?? parsed.sandbox_mode;
  return mode === "workspace-write" || mode === "danger-full-access";
}

/**
 * A coordinator's other ticked projects (`also_folders`) as Codex's own writable folders, with the person's kept (an
 * override replaces their list). Only workspace-write reads it. A folder added later opens at the next resume. One the
 * thread was started with stays open to it for good (codex 0.174.0 keeps it as a workspace root whatever a resume
 * sends), so an empty list, which is still sent, closes only those added later. A `default_permissions` profile is the person's own sandbox and is left alone.
 */
export function codexAlsoFolders(configText: string | null, also: readonly string[] | undefined): Rpc {
  if (!also) return {};
  let parsed: Record<string, any> = {};
  try {
    parsed = configText ? (Bun.TOML.parse(configText) as Record<string, any>) : {};
  } catch {
    return {};
  }
  const profile = typeof parsed.profile === "string" ? parsed.profiles?.[parsed.profile] : undefined;
  if (profile?.default_permissions !== undefined || parsed.default_permissions !== undefined) return {};
  const own = profile?.sandbox_workspace_write?.writable_roots ?? parsed.sandbox_workspace_write?.writable_roots;
  const kept = Array.isArray(own) ? own.filter((path: unknown): path is string => typeof path === "string") : [];
  return { "sandbox_workspace_write.writable_roots": [...new Set([...kept, ...also])] };
}

const realPathOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The trust a thread for `folder` needs in memory so Codex writes none into `config.toml`, found as Codex finds the
 * folder's project: the first of the folder's real path, the folder as given, then its trust root (`codexTrustRoot`)
 * that has an entry. An entry with a trust level: nothing (Codex reads it and writes nothing). None: the folder
 * trusted for this thread only, and only when Codex itself would have written it (`writes`).
 */
export function codexTrustOverride(configText: string | null, folder: string, realFolder: string, trustRoot: string | null, writes: boolean): Record<string, unknown> {
  let projects: Record<string, unknown> = {};
  try {
    const parsed = configText ? (Bun.TOML.parse(configText) as Record<string, unknown>) : {};
    if (parsed.projects && typeof parsed.projects === "object") projects = parsed.projects as Record<string, unknown>;
  } catch {
    // Unreadable: Codex itself would fail on it; nothing is passed.
    return {};
  }
  const keys = [realFolder, folder, ...(trustRoot ? [realPathOr(trustRoot), trustRoot] : [])];
  const found = keys.map((key) => projects[key]).find((entry) => entry !== undefined);
  if (found && typeof found === "object" && typeof (found as { trust_level?: unknown }).trust_level === "string") return {};
  if (!writes) return {};
  return { projects: Object.fromEntries([...new Set([realFolder, folder])].map((key) => [key, { trust_level: "trusted" }])) };
}

/** A small git metadata file's text (a regular file, not a link, at most 64 KiB), or null. */
function metadataFile(path: string): string | null {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A `.git` file's `gitdir:` target, resolved from its folder, or null. */
function gitdirOf(dotGit: string): string | null {
  const text = metadataFile(dotGit)?.trim();
  if (!text?.startsWith("gitdir:")) return null;
  const target = text.slice("gitdir:".length).trim();
  return target ? resolve(dirname(dotGit), target) : null;
}

/** Nearest directory with a real git boundary above `folder`, or null when outside a repository. */
function nearestGitBoundary(folder: string): string | null {
  let base = isDir(folder) ? folder : dirname(folder);
  for (;;) {
    let dir = base;
    let candidate: string | null = null;
    for (;;) {
      if (existsSync(join(dir, ".git"))) {
        candidate = dir;
        break;
      }
      if (dirname(dir) === dir) return null;
      dir = dirname(dir);
    }
    const dotGit = join(candidate, ".git");
    if (!isDir(dotGit) || existsSync(join(dotGit, "HEAD"))) return candidate;
    if (dirname(candidate) === candidate) return null;
    base = dirname(candidate);
  }
}

/**
 * The folder Codex keys a folder's trust by after the folder itself (codex git-utils `resolve_root_git_project_for_trust`):
 * the nearest folder with a `.git`; for a linked worktree, its main checkout, once the worktree's and the main
 * checkout's git metadata agree. Null when there is none, or for a `.git` file that is not a linked worktree.
 */
export function codexTrustRoot(folder: string): string | null {
  const root = nearestGitBoundary(folder);
  if (!root) return null;
  const dotGit = join(root, ".git");
  if (isDir(dotGit)) return root;
  const gitDir = gitdirOf(dotGit);
  if (!gitDir) return null;
  try {
    const stat = lstatSync(gitDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    const canonical = realpathSync(gitDir);
    if (basename(dirname(canonical)) !== "worktrees") return null;
    const commonDir = dirname(dirname(canonical));
    const registered = metadataFile(join(canonical, "gitdir"))?.trim();
    const common = metadataFile(join(canonical, "commondir"))?.trim();
    if (!registered || !common) return null;
    const worktreeDotGit = resolve(canonical, registered);
    if (basename(worktreeDotGit) !== ".git") return null;
    if (realpathSync(dirname(worktreeDotGit)) !== realpathSync(root) || realpathSync(resolve(canonical, common)) !== commonDir) return null;
    const mainRoot = dirname(dirname(dirname(gitDir)));
    const mainDotGit = join(mainRoot, ".git");
    const mainGitDir = isDir(mainDotGit) ? mainDotGit : gitdirOf(mainDotGit);
    if (!mainGitDir || realpathSync(mainGitDir) !== commonDir) return null;
    return mainRoot;
  } catch {
    return null;
  }
}

type TomlTable = Record<string, unknown>;
const isTable = (value: unknown): value is TomlTable => !!value && typeof value === "object" && !Array.isArray(value);

/** A Codex config.toml's text parsed, once per check. Null: none, empty, or not valid TOML. */
export function parseCodexConfig(text: string | null): TomlTable | null {
  if (!text) return null;
  try {
    const parsed = Bun.TOML.parse(text) as unknown;
    return isTable(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** ASCII letters folded, as Rust's `to_ascii_lowercase` / `eq_ignore_ascii_case` fold them. */
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * The trust level `[projects."<key>"]` records, looked up as Codex looks it up (codex-rs/config/src/loader/mod.rs,
 * `normalized_project_trust_keys` and `project_trust_for_lookup_key`): only entries with a `trust_level` count; on
 * Windows the path loses a `\\?\` prefix and is ASCII-folded, then matches a key exactly or ignoring ASCII case (the
 * smallest such key). Separators are never rewritten: Codex does not match `C:/repo` to `C:\repo`.
 */
function codexTrustLevelAt(projects: TomlTable, key: string, platform: NodeJS.Platform): string | undefined {
  const levelOf = (k: string) => {
    const entry = projects[k];
    return isTable(entry) && typeof entry.trust_level === "string" ? entry.trust_level : undefined;
  };
  if (platform !== "win32") return Object.hasOwn(projects, key) ? levelOf(key) : undefined;
  const lookup = asciiLower(key.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, ""));
  if (Object.hasOwn(projects, lookup) && levelOf(lookup) !== undefined) return levelOf(lookup);
  const match = Object.keys(projects)
    .filter((k) => asciiLower(k) === lookup && levelOf(k) !== undefined)
    .sort()[0];
  return match === undefined ? undefined : levelOf(match);
}

/** Codex's decision for one folder: the first of `keys` (its own, its project root's, its trust root's) with a level. */
function codexDirTrusted(projects: TomlTable | null, keys: readonly string[], platform: NodeJS.Platform): boolean {
  if (!projects) return false;
  for (const key of keys) {
    const level = codexTrustLevelAt(projects, key, platform);
    if (level !== undefined) return level === "trusted";
  }
  return false;
}

/** Codex's project root markers: `project_root_markers` in `CODEX_HOME/config.toml`, else `.git` (an empty list: no root). */
function codexRootMarkers(config: TomlTable | null): readonly string[] {
  const markers = config?.project_root_markers;
  return Array.isArray(markers) && markers.every((m) => typeof m === "string") ? (markers as string[]) : [".git"];
}

/** The nearest folder from `folder` up holding a marker (a `.git` folder only with a `HEAD`), as Codex's `discover_project_root`. */
function codexProjectRoot(folder: string, markers: readonly string[]): string | null {
  if (markers.length === 0) return null;
  for (let dir = folder; ; dir = dirname(dir)) {
    for (const marker of markers) {
      const at = join(dir, marker);
      if (!existsSync(at) || (marker === ".git" && isDir(at) && !existsSync(join(at, "HEAD")))) continue;
      return dir;
    }
    if (dirname(dir) === dir) return null;
  }
}

/** The project root's and trust root's keys, which every layer folder falls back to after its own. */
const codexRootKeys = (root: string | null, trustRoot: string | null) => [...(root ? [root] : []), ...(trustRoot ? [realPathOr(trustRoot), trustRoot] : [])];

/** From the project root (or `realFolder` alone when there is none) down to `realFolder`: lowest precedence first. */
function codexLayerDirs(realFolder: string, root: string | null): string[] {
  const dirs = [realFolder];
  if (root) for (let dir = realFolder; dir !== root && dirname(dir) !== dir; ) dirs.push((dir = dirname(dir)));
  return dirs.reverse();
}

/** Folders whose `.codex/config.toml` Codex layers for `folder`, root to leaf (codex-rs/config/src/loader/mod.rs `discover_project_layers`). */
export function codexProjectConfigDirs(folder: string, markers: readonly string[] = [".git"]): string[] {
  const realFolder = realPathOr(folder);
  return codexLayerDirs(realFolder, codexProjectRoot(realFolder, markers));
}

/** Whether Codex trusts `folder`'s own `.codex/` layer (decided per folder: a parent can be trusted while a child is not). */
export function codexFolderTrusted(config: TomlTable | null, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const realFolder = realPathOr(folder);
  const projects = config && isTable(config.projects) ? config.projects : null;
  const keys = [realFolder, folder, ...codexRootKeys(codexProjectRoot(realFolder, codexRootMarkers(config)), codexTrustRoot(realFolder))];
  return codexDirTrusted(projects, keys, platform);
}

/**
 * A trusted folder's `.codex/config.toml`, read only. A link (a dotfiles repo) is followed to its target as Codex
 * follows it, bounded: the target must be a regular file (never a FIFO or device a read would block on), UTF-8, and at
 * most CODEX_PROJECT_CONFIG_MAX_BYTES. Null: none, or one this check cannot read (that layer is skipped; the folder's
 * other layers still count). A `.codex` that is CODEX_HOME is the person's own config, not a project layer (Codex skips it too).
 */
function readCodexProjectConfig(dir: string, codexHomeReal: string | null): TomlTable | null {
  const dotCodex = join(dir, ".codex");
  if (!isDir(dotCodex) || (codexHomeReal !== null && realPathOr(dotCodex) === codexHomeReal)) return null;
  const read = readAgentFile(join(dotCodex, "config.toml"), CODEX_PROJECT_CONFIG_MAX_BYTES);
  return read.kind === "file" ? parseCodexConfig(read.text) : null;
}

const inboxEntryOf = (config: TomlTable | null): unknown => {
  const servers = config?.mcp_servers;
  return isTable(servers) ? servers[INBOX_MCP_SERVER_NAME] : undefined;
};

/** Keys Codex refuses beside `command` (stdio) and beside `url` (streamable HTTP): codex-rs/config/src/mcp_types.rs. */
const CODEX_STDIO_REFUSES = ["url", "bearer_token_env_var", "bearer_token", "http_headers_helper", "http_headers", "env_http_headers", "oauth", "oauth_resource", "auth"];
const CODEX_HTTP_REFUSES = ["args", "env", "env_vars", "cwd", "bearer_token"];

/**
 * Whether Codex would start this merged `mcp_servers.plannotator-inbox` entry: not `enabled = false`, and a string
 * `command` with none of the HTTP keys, or else a string `url` with none of the stdio keys. A repo root's `command`
 * under a subfolder's `url` merges into one entry with both, which Codex refuses ("url is not supported for stdio").
 */
function codexMcpEntryUsable(entry: unknown): boolean {
  if (!isTable(entry) || entry.enabled === false) return false;
  const table: TomlTable = entry;
  const set = (key: string) => table[key] !== undefined;
  const text = (key: string) => typeof table[key] === "string" && (table[key] as string).trim().length > 0;
  if (set("command")) return text("command") && !CODEX_STDIO_REFUSES.some(set);
  return text("url") && !CODEX_HTTP_REFUSES.some(set);
}

/**
 * Whether Codex started in `folder` gets the Inbox tool. A global entry always counts, as it always has here and in
 * Settings → Agents, whatever a project says: project layers only add. Without one, Codex merges each trusted
 * `.codex/config.toml` from the project root down to the folder, key by key, the closest winning (merge_toml_values;
 * each folder's trust decided on its own), and the merged entry must be one Codex starts.
 */
function codexFolderHasInboxTool(config: TomlTable | null, folder: string, platform: NodeJS.Platform, codexHomeReal: string | null): boolean {
  if (inboxEntryOf(config) !== undefined) return true;
  const projects = config && isTable(config.projects) ? config.projects : null;
  if (!projects) return false;
  const realFolder = realPathOr(folder);
  const root = codexProjectRoot(realFolder, codexRootMarkers(config));
  const rootKeys = codexRootKeys(root, codexTrustRoot(realFolder));
  let merged: unknown;
  for (const dir of codexLayerDirs(realFolder, root)) {
    if (!codexDirTrusted(projects, [...(dir === realFolder ? [realFolder, folder] : [dir]), ...rootKeys], platform)) continue;
    const layer = inboxEntryOf(readCodexProjectConfig(dir, codexHomeReal));
    if (layer === undefined) continue;
    merged = isTable(layer) && isTable(merged) ? { ...merged, ...layer } : layer;
  }
  return codexMcpEntryUsable(merged);
}

/**
 * Whether Codex has Plannotator's Inbox tool: with no `folders`, `CODEX_HOME/config.toml` has the entry; with
 * `folders`, Codex started in at least one of them gets it (codexFolderHasInboxTool). `config` is the global file
 * parsed once by the caller. The reads are synchronous: per folder a few stats up to its project root, and only a
 * trusted folder's `.codex/config.toml` is read (at most CODEX_PROJECT_CONFIG_MAX_BYTES each).
 */
export function codexInboxMcpConfigured(
  config: TomlTable | null,
  folders: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
  codexHomeDir: string | null = null,
): boolean {
  if (folders.length === 0) return inboxEntryOf(config) !== undefined;
  const codexHomeReal = codexHomeDir === null ? null : realPathOr(codexHomeDir);
  return folders.some((folder) => codexFolderHasInboxTool(config, folder, platform, codexHomeReal));
}

async function listCodexModels(argv: string[], env: Readonly<Record<string, string>>, cwd: string, ms: number, platform: NodeJS.Platform): Promise<LaunchChoiceLists | null> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true });
  } catch {
    return null;
  }
  const stdin = proc.stdin as ChildInput;
  // A Codex gone before it answers ends its stdout, and the listing answers null.
  const send = (message: Rpc) => void writeToChild(stdin, `${JSON.stringify(message)}\n`);
  const kill = () => { if (proc.exitCode === null && proc.signalCode === null) killLaunchChild(proc, platform, "SIGKILL"); };
  const timer = setTimeout(kill, ms);
  const data: unknown[] = [];
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "plannotator", title: "Plannotator", version: "1.0.0" } } });
    send({ method: "initialized" });
    send({ id: 2, method: "model/list", params: {} });
    const decoder = new TextDecoder();
    let buffer = "";
    let pages = 0;
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let message: Rpc;
        try {
          message = JSON.parse(line) as Rpc;
        } catch {
          continue;
        }
        if (message.id !== 2 + pages || typeof message.method === "string") continue;
        if (!Array.isArray(message.result?.data)) return null;
        data.push(...message.result.data);
        const next = message.result.nextCursor;
        if (typeof next !== "string" || !next || ++pages >= 5) return parseCodexModels({ data });
        send({ id: 2 + pages, method: "model/list", params: { cursor: next } });
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    closeChildInput(stdin);
    setTimeout(kill, 2_000).unref?.();
  }
}

// ── The process ──

/** Why the Inbox ended a process (null on the process: it ended on its own). */
type CodexEnding = "stop" | "handoff" | "restart" | "close";

type Rpc = Record<string, any>;

interface CodexProcess {
  launchId: string;
  thread: string;
  proc: LaunchChild;
  exited: boolean;
  /** Its boat machine fell asleep between turns: still this idle agent, and the next turn wakes it (`deliver`). */
  asleep?: boolean;
  exitCode: number | null;
  ending: CodexEnding | null;
  /** The thread is loaded on this process (started or resumed): turns may go in. */
  ready: boolean;
  /** Where this computer's Codex keeps its thread (`sawConversation`). */
  store?: string;
  /** The turn running now, and since when (ms). */
  turn: { id: string; since: number } | null;
  /** A turn has ended on it (`LaunchLive.turned`). */
  turned?: true;
  /** When it last sent an `item/*` notification for its thread, or anything for a sub-agent's (ms): `LaunchLive.lastOutputAt`. */
  outputAt?: number;
  /** This turn's items that started and have not completed, words and reasoning aside: `LaunchLive.callOpen`. */
  openItems: Set<string>;
  waiters: Map<string, { resolve: (result: Rpc) => void; reject: (error: Error) => void }>;
  stderr: string;
  ended: Promise<number>;
  /** An `error` notification's text for the running turn, kept for its `turn/completed`. */
  turnError: string | null;
  /** The running turn's last answer (its latest `agentMessage` that is no commentary). */
  words?: string;
  /** The last turn's failure (its note is in the thread), by its turn id: null once a turn starts or one ends well. */
  failed?: LaunchTurnError | null;
  /** The item each turn not yet ended was handed for (`deliver`'s `item`), by turn id: what its failure's Try again sends. */
  items?: Map<string, string | null>;
  /** The lines of its output handled, and how many were when its turn began (`keepTurn`). */
  lines: number;
  turnLine?: number;
  /** An earlier Inbox's, on boat (`takeUp`): while its turn runs its output may still be on its way again. */
  takenUp?: true;
  /** The last turn that ended, by id: a `turn/start` answer read after that turn's `turn/completed` keeps nothing in `items`. */
  endedTurn?: string | null;
  /**
   * The `codex` this process runs: its resolved path, and the version the `available()` check found there when it
   * spawned (null: no check of that path). Kept from the spawn, so an upgrade in place later never names the new
   * version for this older process.
   */
  ran?: CodexRan;
  /** When it was spawned (ms): the cut turn's record names the process by its pid and this. */
  startedAt?: number;
  /** Its next turn is the restart pickup's own ("Go on where you left off."). */
  pickup?: true;
  /** Replies `deliver` handed over that Codex holds in memory, until it shows them (`CodexHeld`). */
  held?: Set<CodexHeld>;
  /** The last turns that started, by id: a queued `turn/start` whose answer is read after its `turn/started`. */
  begun?: Set<string>;
  /** The person's words in each turn of the thread, in order: `thread/resume`'s turns, then this process's own. */
  history?: CodexTurnWords[];
}

/** The person's words Codex recorded in one turn of the thread. */
interface CodexTurnWords {
  id: string;
  words: string[];
}

/**
 * A reply Codex holds in its app-server's memory, which dies with it: a turn queued behind the running one (in once
 * it starts), or words steered into the running turn (in once Codex shows them as a `userMessage` item, at that turn's
 * next model call). `seen`: Codex showed its first line already. `settle`: true once in the thread, false if it never
 * will be from this process.
 */
interface CodexHeld {
  head: string;
  turn?: string;
  steered?: boolean;
  seen: boolean;
  settle?: (inThread: boolean) => void;
}

/** A restart under way (`resume`): what cancelled it, and when it is over. */
interface CodexSpawning {
  cancel: "stop" | "handoff" | null;
  done: Promise<void>;
}

/** The text of every `userMessage` item in `thread/resume`'s turns (the turns that started; a queued one is in none). */
export function codexUserWords(turns: unknown): string[] {
  const words: string[] = [];
  const visit = (value: unknown, user: boolean): void => {
    if (Array.isArray(value)) for (const one of value) visit(one, user);
    else if (value && typeof value === "object") {
      const item = value as Rpc;
      const inside = user || item.type === "userMessage";
      if (inside && typeof item.text === "string") words.push(item.text);
      for (const [key, one] of Object.entries(item)) if (key !== "text") visit(one, inside);
    }
  };
  visit(turns, false);
  return words;
}

const WAKE_HEAD = /^Plannotator Inbox: .*\((msg_[0-9A-HJKMNP-TV-Z]{26})\)$/;
/** Whether `words` are the item `head` starts: the same message id on their own first line (the thread may have been renamed since), else `head` as it is. */
const sameItem = (words: string, head: string): boolean => {
  const id = WAKE_HEAD.exec(head)?.[1];
  return id ? WAKE_HEAD.exec(words.split("\n")[0]!)?.[1] === id : words.includes(head);
};

/** `codexUserWords` per turn of `thread/resume`'s turns, in order. */
export function codexTurnWords(turns: unknown): CodexTurnWords[] {
  return Array.isArray(turns) ? turns.flatMap((turn: Rpc) => (turn && typeof turn.id === "string" ? [{ id: turn.id, words: codexUserWords(turn) }] : [])) : [];
}

class RpcError extends Error {
  constructor(
    message: string,
    readonly timedOut = false,
  ) {
    super(message);
  }
}

/** Codex as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createCodexLaunchHost(
  ctx: LaunchHostContext,
  options: { readyMs?: number; requestMs?: number; parseConfig?: (text: string | null) => TomlTable | null } = {},
) {
  const readyMs = options.readyMs ?? READY_MS;
  const requestMs = options.requestMs ?? REQUEST_MS;
  const parseConfig = options.parseConfig ?? parseCodexConfig;
  /** The person's Codex home: their login shell's `CODEX_HOME`, else the Inbox's, else `~/.codex` (as Codex finds it). */
  const homeEnv = () => ctx.shell()?.CODEX_HOME ?? ctx.ownEnv().CODEX_HOME;
  const codexHomeDir = () => codexHome(createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env: { HOME: ctx.homeDir, ...(homeEnv() ? { CODEX_HOME: homeEnv() } : {}) } }));
  const configText = (): string | null => {
    try {
      return readFileSync(join(codexHomeDir(), "config.toml"), "utf8");
    } catch {
      return null;
    }
  };
  /** This Inbox's data dir for an app-server it starts; null when it is the default (the MCP entry finds it alone). */
  const dataDirArg = launchDataDirArg(ctx);

  /** The running (or last) process of each thread, by thread id. */
  const procs = new Map<string, CodexProcess>();
  /** Restarts under way, by thread id. */
  const spawning = new Map<string, CodexSpawning>();
  /** Threads whose turn an earlier Inbox's exit cut short (`turnCut`), as inbox-launch-acp.ts keeps them. */
  const goOn = new Map<string, AcpTurnRecord & { dir: string }>();
  /** `codex login status` runs under way, by CLI and home: checks at the same time (many Sends at once) share one. */
  const loginChecks = new Map<string, ReturnType<AgentEnvironment["run"]>>();
  /** Threads whose last turn was cut and is not picked up: Codex ended on its own during it, or a restart cut its pickup too. */
  const lost = new Set<string>();
  /** Threads moving to a new app-server because Codex was upgraded (`deliver`): busy meanwhile, never read as stopped. */
  const upgrading = new Set<string>();
  /** Every message a thread's app-servers wrote, counted across its processes (`live.polls` never goes back). */
  const polls = new Map<string, number>();
  /** The engine's permission context, for the thread notes (set once by `permissions`). */
  let threads: LaunchPermissionContext | null = null;
  let permissions: ReturnType<typeof createCodexPermissions> | null = null;
  /** This Inbox's requests, told from an earlier one's on a process it takes up. */
  const rpcRun = randomBytes(3).toString("hex");
  let rpcIds = 0;
  let notes = 0;
  /** The launches whose thread already says Codex refused full permissions (one note each). */
  const fullRefusedNoted = new Set<string>();

  const turnTo = (p: CodexProcess, turn: CodexProcess["turn"]) => {
    // Its boat machine, if it has one, stays up while a turn runs.
    const changed = !p.turn !== !turn;
    if (changed) ctx.boat?.turn(p.launchId, turn !== null);
    if (turn && !p.turn) p.turnLine = p.lines;
    if (turn) lost.delete(p.thread);
    // Not on boat: a turn there outlives this Inbox (`takeUp`).
    if (turn && !p.turn && !p.proc.detach) markAcpTurn(ctx.launchDir(p.launchId), { ref: p.thread, pid: p.proc.pid, startedAt: p.startedAt, ...(p.pickup ? { goOn: true } : {}) });
    if (turn && !p.turn) delete p.pickup;
    if (!turn && p.turn) p.turned = true;
    p.turn = turn;
    if (changed) keepTurn(p);
  };
  /**
   * A turn on boat outlives this Inbox: the next one hears its output again from where it began (`takeUp`). Its cards,
   * steps and notes are the same ones then, by their keys.
   */
  const keepTurn = (p: CodexProcess) => p.proc.keep?.(p.turn ? p.turnLine! : p.lines, p.turn && { turn: p.turn, items: [...(p.items ?? [])] });

  const turnWords = (p: CodexProcess, id: string): CodexTurnWords => {
    const history = (p.history ??= []);
    for (let at = history.length - 1; at >= 0; at--) if (history[at]!.id === id) return history[at]!;
    history.push({ id, words: [] });
    return history.at(-1)!;
  };

  const began = (p: CodexProcess, id: string) => {
    const ids = (p.begun ??= new Set());
    ids.add(id);
    if (ids.size > 16) ids.delete(ids.values().next().value!);
    turnWords(p, id);
    for (const held of p.held ?? []) if (!held.steered && held.turn === id) held.settle?.(true);
  };

  /** A turn ended: a reply held for it that Codex never showed is not in the thread (Codex records what it holds first). */
  const turnOver = (p: CodexProcess, id: string) => {
    for (const held of p.held ?? []) if (held.turn === id) held.settle?.(held.steered ? held.seen : p.begun?.has(id) === true);
  };

  /** The person's words Codex recorded in turn `id` (a `userMessage` item): kept with that turn, and a reply held for them is in. */
  const userWords = (p: CodexProcess, id: unknown, words: string[]) => {
    if (typeof id === "string") {
      const turn = turnWords(p, id);
      for (const one of words) if (!turn.words.includes(one)) turn.words.push(one);
    }
    for (const held of p.held ?? []) {
      if (!words.some((one) => one.includes(held.head))) continue;
      held.seen = true;
      held.settle?.(true);
    }
  };

  const running = (thread: string): CodexProcess | null => {
    const p = procs.get(thread);
    return p && !p.exited ? p : null;
  };

  /**
   * False when the write failed at once; `onGone` runs when it fails, at once or later (Codex gone: its exit is
   * recorded by `ended`).
   */
  const write = (p: CodexProcess, message: Rpc, onGone?: () => void): boolean =>
    writeToChild(p.proc.stdin, `${JSON.stringify(message)}\n`, onGone);
  const request = (p: CodexProcess, method: string, params: Rpc, ms = requestMs): Promise<Rpc> =>
    new Promise((resolveRpc, rejectRpc) => {
      if (p.exited) return rejectRpc(new RpcError("Codex is not running"));
      const id = `inbox-${rpcRun}-${++rpcIds}`;
      const turnOnBoat = method === "turn/start" && p.proc.up !== undefined;
      let woken = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const begin = () => {
        timer = setTimeout(async () => {
          // A machine that fell asleep after it took it says nothing by itself: it is woken, and answers.
          if (turnOnBoat && woken++ < 3 && (await p.proc.up!().catch(() => "up")) === "woke" && p.waiters.has(id)) return begin();
          if (!p.waiters.delete(id)) return;
          rejectRpc(new RpcError(`Codex did not answer ${method} within ${Math.round(ms / 1000)} s`, true));
        }, ms);
      };
      p.waiters.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolveRpc(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          rejectRpc(error);
        },
      });
      const gone = () => {
        clearTimeout(timer);
        p.waiters.delete(id);
        rejectRpc(new RpcError("Codex is not running"));
      };
      // On boat it may be a while on its way (the line is down): its time counts from when the machine has it, and only
      // for a turn, since the rest must not wait for the line.
      if (turnOnBoat) void Promise.resolve(p.proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`)).then(() => p.waiters.has(id) && begin(), gone);
      else {
        begin();
        write(p, { id, method, params }, gone);
      }
    });

  /** One note from the thread in the launch's thread (a failed turn, a question answered Cancel). */
  const note = (launchId: string, thread: string, body: string, key: string, turnError = false) => {
    const root = threads?.rootOf(launchId);
    if (!threads || !root) return;
    writeLaunchNote(threads, root, { author: { host: INBOX_CODEX_HOST, session: thread, name: INBOX_CODEX_NAME }, body, key, turnError }, ctx.log);
  };

  /** A server request no card can show: Cancel at once, and one note in the thread saying so. */
  const cannotAsk = (p: CodexProcess, id: string | number, method: string, params: Rpc) => {
    if (method === "mcpServer/elicitation/request") write(p, { id, result: { action: "cancel", content: null } });
    else write(p, { id, error: { code: -32601, message: "The Plannotator Inbox cannot answer this request." } });
    const title = params?.message ?? params?.questions?.[0]?.question ?? params?.questions?.[0]?.header ?? "";
    ctx.startLog(p.launchId, `codex ${method} answered cancelled: ${String(title).slice(0, 200)}`);
    ctx.log(`Inbox launch ${p.launchId}: a Codex ${method} answered Cancel`);
    note(p.launchId, p.thread, codexQuestionNote(title), `codex-ask-${p.launchId}-${String(id)}-${(p.proc.keep && p.turn?.id) || ++notes}`);
  };

  const onMessage = (p: CodexProcess, message: Rpc) => {
    polls.set(p.thread, (polls.get(p.thread) ?? 0) + 1);
    const hasId = message.id !== undefined && message.id !== null;
    if (hasId && typeof message.method !== "string") {
      const waiter = p.waiters.get(String(message.id));
      if (!waiter) return;
      p.waiters.delete(String(message.id));
      if (message.error) waiter.reject(new RpcError(String(message.error?.message ?? "Codex refused it")));
      else waiter.resolve((message.result ?? {}) as Rpc);
      return;
    }
    if (typeof message.method !== "string") return;
    const params = (message.params ?? {}) as Rpc;
    if (hasId) {
      // Codex asking leave to run one of the Inbox's own tools: a session the Inbox started uses them without asking.
      if (codexInboxToolElicitation(message.method, params, p.thread)) {
        write(p, { id: message.id, result: CODEX_ELICITATION_ACCEPT });
        ctx.startLog(p.launchId, `codex ${message.method} for the Inbox's own tools: accepted`);
        return;
      }
      if (CODEX_APPROVALS.has(message.method) && permissions && params.threadId === p.thread) permissions.asked(p, message.id, message.method, params);
      else cannotAsk(p, message.id, message.method, params);
      return;
    }
    // Notifications of another thread (a subagent's) count as life and as its output, nothing more.
    if (params.threadId !== undefined && params.threadId !== p.thread) {
      p.outputAt = Date.now();
      return;
    }
    // Its own items only: the person's words echoed as a turn starts are not its output.
    if (message.method.startsWith("item/") && params.item?.type !== "userMessage") p.outputAt = Date.now();
    else if ((message.method === "item/started" || message.method === "item/completed") && params.item?.type === "userMessage") userWords(p, params.turnId, codexUserWords([params.item]));
    // A command, tool call or sub-agent item runs from its start to its end; its words and reasoning are not calls.
    const itemId = params.item?.id;
    if (typeof itemId === "string" && !CODEX_TALK_ITEMS.has(params.item.type)) {
      if (message.method === "item/started") p.openItems.add(itemId);
      else if (message.method === "item/completed") p.openItems.delete(itemId);
    }
    if (message.method === "turn/started" || message.method === "turn/completed") p.openItems.clear();
    ctx.steps?.codex(p.launchId, message.method, params);
    switch (message.method) {
      case "thread/tokenUsage/updated": {
        const { last, modelContextWindow } = params.tokenUsage ?? {};
        const context = codexContextOf(last?.totalTokens, modelContextWindow);
        if (context !== undefined && p.thread) ctx.hostFacts?.(p.thread, { context });
        if (typeof last?.totalTokens === "number") ctx.facts?.conversation(p.launchId, { tokens: last.totalTokens, window: typeof modelContextWindow === "number" ? modelContextWindow : null }, false);
        return;
      }
      case "thread/settings/updated": {
        const settings = params.threadSettings;
        if (p.thread && settings) ctx.hostFacts?.(p.thread, { model: settings.model, effort: settings.effort });
        return;
      }
      case "turn/started": {
        const id = params.turn?.id;
        if (typeof id === "string") turnTo(p, { id, since: p.turn?.id === id ? p.turn.since : Date.now() });
        if (typeof id === "string") began(p, id);
        p.turnError = null;
        p.failed = null;
        p.words = "";
        threads?.onChange();
        return;
      }
      case "item/completed": {
        if (params.item?.type === "agentMessage" && params.item.phase !== "commentary" && typeof params.item.text === "string") p.words = params.item.text;
        return;
      }
      case "turn/completed": {
        const turn = params.turn ?? {};
        const since = p.turn?.since ?? 0;
        if (!p.turn || p.turn.id === turn.id) turnTo(p, null);
        if (p.store) sawConversation(ctx.launchDir(p.launchId), p.thread, p.store);
        if (p.ending !== "close" || turn.status !== "interrupted") clearAcpTurn(ctx.launchDir(p.launchId));
        if (typeof turn.id === "string") turnOver(p, turn.id);
        permissions?.turnEnded(p.thread);
        ctx.facts?.turnEnded(p.launchId);
        p.failed = null;
        // A turn not begun through `deliver` (none recorded) was for nothing Try again may send.
        const item = typeof turn.id === "string" ? (p.items?.get(turn.id) ?? null) : null;
        if (typeof turn.id === "string") p.items?.delete(turn.id);
        p.endedTurn = typeof turn.id === "string" ? turn.id : null;
        if (turn.status === "failed") {
          const text = typeof turn.error?.message === "string" ? turn.error.message : (p.turnError ?? "");
          if (existsSync(ctx.launchDir(p.launchId))) ctx.startLog(p.launchId, `codex ${p.thread}: the turn ended with an error: ${text.slice(0, 2000)}`);
          // The `codex` this process was spawned from, as the check knew it then.
          const ran: CodexRan | null = p.ran ?? null;
          ctx.log(`Inbox launch ${p.launchId}: a Codex turn ended with an error (codex ${ran?.version ?? "of unknown version"} at ${ran?.path ?? "an unknown path"}): ${text.slice(0, 200)}`);
          const key = `${String(turn.id ?? "")}${p.proc.keep && turn.id ? "" : `-${++notes}`}`;
          const limit = turn.error?.codexErrorInfo === "usageLimitExceeded";
          if (!limit) note(p.launchId, p.thread, codexTurnErrorNote(text, ran), `codex-error-${p.launchId}-${key}`, true);
          // The run line's "couldn't answer" (`turnError`), until the next turn starts.
          p.failed = { key, text, at: Date.now(), noted: !limit, item, ...(limit ? { limit } : {}) };
        } else if (turn.status === "completed" && p.words && threads) {
          postTurnWords(threads, { item, since, author: { host: INBOX_CODEX_HOST, session: p.thread, name: INBOX_CODEX_NAME }, text: p.words }, ctx.log);
        }
        p.words = "";
        p.turnError = null;
        threads?.onChange();
        if (!p.ending) threads?.turnOver?.();
        return;
      }
      case "error": {
        // A retry follows: its own end decides. Otherwise kept for the turn's `turn/completed`.
        if (params.willRetry !== true && typeof params.error?.message === "string") p.turnError = params.error.message;
        return;
      }
      case "account/rateLimits/updated":
        // Boat's Codex runs on a login of its own.
        if (p.ran) ctx.codexLimits?.(params);
        return;
      case "item/started": {
        if (params.item?.type === "fileChange") permissions?.fileChange(params.item.id, params.item.changes);
        return;
      }
      default:
        return;
    }
  };

  /**
   * The thread's settings: the folder, its trust in memory (so `config.toml` stays as it is), and this Inbox's data dir
   * for the MCP entry; with `own` (unless Codex refused it), its Inbox tools need no approval (inbox-launch-codex-full.ts).
   */
  const threadConfig = (launch: InboxLaunchRecord, seat: BoatSeat | null, own = true): Rpc | null => {
    // A machine of its own: nothing of this computer's config or folders is there to read.
    if (launch.boat) return { projects: { [launch.folder]: { trust_level: "trusted" } }, ...(seat?.inbox ? { [`mcp_servers.${INBOX_MCP_SERVER_NAME}`]: seat.inbox } : {}), ...(own && seat?.inbox ? codexInboxToolsConfig() : {}), ...codexThreadChoice(launch).config };
    const text = configText();
    const real = realPathOr(launch.folder);
    const data = dataDirArg();
    const config: Rpc = {
      ...codexTrustOverride(text, launch.folder, real, codexTrustRoot(real), codexWritesTrust(text)),
      ...(data ? { [`mcp_servers.${INBOX_MCP_SERVER_NAME}.env.PLANNOTATOR_DATA_DIR`]: data } : {}),
      ...(own ? codexInboxToolsConfig() : {}),
      ...codexAlsoFolders(text, launch.also_folders),
      ...codexThreadChoice(launch).config,
    };
    return Object.keys(config).length > 0 ? config : null;
  };

  /** Hears a process: its output, its sleep, its end. */
  const follow = (p: CodexProcess) => {
    void p.proc.slept?.then(() => {
      // Between turns it only sleeps; with a turn under way that turn is lost, as when a process here is killed.
      if (p.turn || !p.ready) return kill(p);
      p.asleep = true;
      // A turn it has not answered for goes again to the next one (`deliver`).
      for (const waiter of p.waiters.values()) waiter.reject(new RpcError("it did not last on its machine"));
      p.waiters.clear();
    });
    p.ended = p.proc.exited.then((code) => {
      p.exited = true;
      p.exitCode = code;
      const died = p.turn !== null && p.ending === null;
      if (died) lost.add(p.thread);
      if (!p.proc.detach) {
        if (died) markAcpTurn(ctx.launchDir(p.launchId), { ref: p.thread, goOn: true });
        else if (p.ending !== "close") clearAcpTurn(ctx.launchDir(p.launchId));
      }
      turnTo(p, null);
      for (const held of p.held ?? []) held.settle?.(false);
      ctx.steps?.turnEnd(p.launchId);
      ctx.steps?.jobsGone(p.launchId);
      p.ready = false;
      for (const waiter of p.waiters.values()) waiter.reject(new RpcError("Codex is not running"));
      p.waiters.clear();
      permissions?.processEnded(p);
      if (existsSync(ctx.launchDir(p.launchId))) {
        ctx.startLog(p.launchId, `codex app-server ${p.thread}: exited ${code}${p.ending ? ` (${p.ending})` : ""}${p.stderr.trim() ? `\n[stderr]\n${p.stderr.trim().slice(-2000)}` : ""}`);
      }
      threads?.onChange();
      return code;
    });
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of p.proc.stdout) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at).replace(/\r$/, "");
            buffer = buffer.slice(at + 1);
            p.lines++;
            if (!line.trim()) continue;
            try {
              onMessage(p, JSON.parse(line) as Rpc);
            } catch {
              // Not JSON, or a handler's own failure: never the end of the reader.
            }
          }
          if (buffer.length > LINE_MAX) {
            buffer = "";
            kill(p, "SIGTERM");
          }
        }
      } catch {
        // The pipe closed with the process.
      }
    })();
    void (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of p.proc.stderr) p.stderr = `${p.stderr}${decoder.decode(chunk, { stream: true })}`.slice(-8000);
      } catch {
        // Closed.
      }
    })();
  };

  /** `takeUp` once more, for those that could not be reached (boat was not linked). */
  let again = () => {};
  /** The turns an earlier Inbox left running on boat, taken up where they began: each goes on as if nothing had happened. */
  const takeUp = (roots: readonly InboxMessage[]) => {
    for (const { launch } of roots) {
      if (!launch?.boat || launch.agent !== INBOX_CODEX_HOST || launch.deleted_at || !launch.session_ref || running(launch.session_ref)) continue;
      const left = ctx.boat?.left(launch);
      if (!left) continue;
      const { turn, items } = left.state as { turn: { id: string; since: number }; items: [string, string | null][] };
      const p: CodexProcess = { launchId: launch.id, thread: launch.session_ref, proc: left.child, exited: false, exitCode: null, ending: null, ready: true, turn, turnLine: 0, takenUp: true, openItems: new Set(), waiters: new Map(), stderr: "", ended: null as never, turnError: null, items: new Map(items), lines: 0 };
      procs.set(p.thread, p);
      follow(p);
    }
  };

  /** What of the Inbox's own a thread opens with: full permissions (`full`), its tools needing no approval (`tools`). */
  type CodexAdditions = { full: boolean; tools: boolean };
  /** `refusedFull`: the launch wanted full permissions, Codex refused them, and the thread runs in the person's own settings. */
  type SpawnResult = { ok: true; thread: string; refusedFull?: string } | { ok: false; cancelled: boolean; missing: boolean; text: string; output: string; /** Absent: it may well pass. */ code?: StartCode };
  /**
   * One app-server for a launch's thread (`thread`: resume it; null: start a new one), in the launch's folder;
   * resolves once the thread is loaded on it (or it could not be). Nothing is spawned once `cancelled()`.
   */
  const spawnCodex = async (launch: InboxLaunchRecord, thread: string | null, name: string, login: Readonly<LaunchEnv>, cancelled: () => boolean): Promise<SpawnResult> => {
    const { env, path } = launch.boat ? { env: {}, path: "codex" } : await codexOf(login);
    if (!path) return { ok: false, cancelled: false, missing: true, text: "codex is not on the login PATH.", output: "codex not found" };
    if (cancelled()) return { ok: false, cancelled: true, missing: false, text: "", output: "" };
    const argv = [path, "app-server"];
    let proc: LaunchChild;
    let seat: BoatSeat | null = null;
    try {
      if (launch.boat) {
        if (!ctx.boat) throw new Error("boat is not linked. Link it in Settings → Cloud agents, then try again.");
        seat = await ctx.boat.open(launch);
        proc = await seat.spawn(argv);
      } else {
        const cli = launchCliArgv(argv, ctx.platform, createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env }).which);
        proc = Bun.spawn(cli, { cwd: launch.folder, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true }) as LaunchChild;
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, cancelled: false, missing: false, text: codexCause(boatStartWords(error)), output: text, ...(boatStartLasts(error) ? { code: "lasting" as const } : {}) };
    }
    const key = thread ?? `pending-${launch.id}`;
    const p: CodexProcess = { launchId: launch.id, thread: key, proc, exited: false, exitCode: null, ending: null, ready: false, turn: null, openItems: new Set(), waiters: new Map(), stderr: "", ended: null as never, turnError: null, lines: 0, startedAt: Date.now(), ...(launch.boat ? {} : { ran: { path, version: checked?.path === path ? checked.version : null, file: codexFileOf(path) } }) };
    if (thread) procs.set(thread, p);
    follow(p);

    const fail = async (why: string, code: StartCode = "failed"): Promise<SpawnResult> => {
      const endedItself = p.exited;
      if (!p.exited) {
        closeChildInput(p.proc.stdin);
        kill(p, "SIGTERM");
      }
      await Promise.race([p.ended, Bun.sleep(2_000)]);
      if (thread && procs.get(thread) === p) procs.delete(thread);
      const said = endedItself ? p.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200) : undefined;
      return { ok: false, cancelled: false, missing: false, text: codexCause(said && !why ? said : why || said || "It exited before it answered"), output: `codex app-server\n${p.stderr.trim().slice(-2000)}`, code };
    };
    /** The home Codex says it uses: its threads are kept there. An older Codex says none. */
    let home: string | null = null;
    try {
      const hello: Rpc = await request(p, "initialize", { clientInfo: { name: "plannotator", title: "Plannotator", version: "1.0.0" } }, readyMs);
      home = typeof hello.codexHome === "string" && hello.codexHome ? hello.codexHome : null;
      write(p, { method: "initialized" });
      // No login: say how to sign in now, before a thread exists (Codex itself would only fail the first turn).
      const account = await request(p, "account/read", {}, readyMs).catch((): null => null);
      if (account && codexSignedOut(account)) return await fail(launch.boat ? CODEX_SIGNED_OUT_ON_BOAT : CODEX_SIGNED_OUT, "lasting");
      const model = codexThreadChoice(launch).model;
      // The Inbox's additions: full permissions when the launch has them, and its own tools needing no approval. A
      // Codex that refuses them gets the thread again with less: the tools' approval dropped first (an older Codex may
      // not know its key, and full permissions alone still start full), then full permissions, then both. They never
      // cost a start; the launch counts as refused full permissions only when full permissions alone were refused.
      const chosen = (adds: CodexAdditions) => {
        const config = threadConfig(launch, seat, adds.tools);
        return { ...(model ? { model } : {}), ...(adds.full ? codexFullParams(launch) : {}), ...(config ? { config } : {}) };
      };
      const open = (adds: CodexAdditions) =>
        thread ? request(p, "thread/resume", { threadId: thread, ...chosen(adds) }, readyMs) : request(p, "thread/start", { cwd: launch.folder, ...chosen(adds) }, readyMs);
      const tries: CodexAdditions[] = [
        ...(launch.full_permissions === true ? [{ full: true, tools: true }, { full: true, tools: false }] : []),
        { full: false, tools: true },
        { full: false, tools: false },
      ];
      let refusedFull: string | undefined;
      let opened: Rpc | undefined;
      for (const [at, adds] of tries.entries()) {
        try {
          opened = await open(adds);
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!(error instanceof RpcError) || error.timedOut || p.exited || /active writer/i.test(message) || at === tries.length - 1) throw error;
          const next = tries[at + 1]!;
          const keeps = [...(next.full ? ["full permissions"] : []), ...(next.tools ? ["the Inbox tools' approval"] : [])].join(" and ") || "neither";
          ctx.startLog(launch.id, `${thread ? "thread/resume" : "thread/start"} refused (${message.slice(0, 500)}); again with ${keeps}`);
          if (adds.full && !adds.tools) refusedFull = message;
        }
      }
      if (refusedFull !== undefined) ctx.log(`Inbox launch ${launch.id}: Codex refused full permissions; it runs with the person's own Codex settings`);
      let id: string;
      if (thread) {
        id = thread;
        p.history = codexTurnWords(opened?.thread?.turns);
      } else {
        const made = opened?.thread?.id;
        if (typeof made !== "string" || !made) return await fail("Codex answered thread/start without a thread");
        id = made;
        p.thread = id;
        procs.set(id, p);
        polls.set(id, (polls.get(id) ?? 0) + (polls.get(key) ?? 0));
        polls.delete(key);
        // The thread's name in Codex's own lists; a refusal is not a failed start.
        await request(p, "thread/name/set", { threadId: id, name: name.trim() || "Inbox" }, readyMs).catch((error: unknown) => {
          ctx.startLog(launch.id, `thread/name/set: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
      p.ready = true;
      ctx.hostFacts?.(id, { model: opened?.model, effort: opened?.reasoningEffort });
      if (!launch.boat && home) {
        p.store = join(home, "sessions");
        if (thread) sawConversation(ctx.launchDir(launch.id), id, p.store);
      }
      if (launch.boat && !p.turn) ctx.boat?.turn(launch.id, false);
      ctx.startLog(launch.id, `codex app-server in ${launch.folder}\nready: thread ${id}${thread ? " (resumed)" : ""}${launch.full_permissions && refusedFull === undefined ? ", full permissions" : ""}`);
      // Said once per launch: a refused resume records the launch not full (`resume`), so later ones never ask again.
      if (refusedFull !== undefined && !fullRefusedNoted.has(launch.id)) {
        fullRefusedNoted.add(launch.id);
        note(launch.id, id, codexFullRefusedNote(refusedFull), `codex-full-refused-${launch.id}-${++notes}`);
      }
      return { ok: true, thread: id, ...(refusedFull !== undefined ? { refusedFull } : {}) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/active writer/i.test(message)) return await fail(CODEX_HELD_ELSEWHERE);
      if (!NO_THREAD.test(message)) return await fail(p.exited ? "" : message);
      if (seat) return await fail(p.exited ? "" : message, seat.filled ? "gone" : "lost");
      const gone = !!thread && !!home && !launch.adopted_session && sameConversationStore(ctx.launchDir(launch.id), thread, join(home, "sessions")) && !codexRolloutIn(home, thread);
      return await fail(p.exited ? "" : message, gone ? "gone" : "failed");
    }
  };

  /** The env an app-server gets and the `codex` found in it. */
  const codexOf = async (login: Readonly<LaunchEnv>) => {
    const env = codexSpawnEnv(login.PATH ? login : ((await ctx.environment()).env as LaunchEnv), dataDirArg());
    const path = createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env }).which("codex") ?? (await ctx.environment()).which("codex");
    return { env, path };
  };

  /**
   * The `codex` a new process would run is not the one this process runs: another file, or another version (a shim's
   * file stays the same over an upgrade). Not known: no.
   */
  const upgraded = async (p: CodexProcess): Promise<boolean> => {
    const { path } = await codexOf(await ctx.loginEnv().catch((): LaunchEnv => ({})));
    if (!path || !p.ran) return false;
    const file = codexFileOf(path);
    const replaced = !!file && !!p.ran.file && file !== p.ran.file;
    if (!replaced && !p.ran.version) return false;
    // Asked now, never the answer kept for a minute: behind a shim, only the version says it was upgraded.
    const e = await ctx.environment();
    const version = parseCodexCliVersion((await e.run(launchCliArgv([path, "--version"], ctx.platform, e.which), { timeoutMs: 10_000 })).stdout)?.join(".") ?? null;
    if (!replaced && (version === null || version === p.ran.version)) return false;
    // What the new process records as its own.
    checked = { path, version };
    return true;
  };

  const kill = (p: CodexProcess, signal?: NodeJS.Signals) => {
    if (p.exited) return;
    if (p.proc.detach) p.proc.kill(signal); // An owned child on boat has no Windows process id here.
    else killLaunchChild(p.proc, ctx.platform, signal);
  };

  /** End a process: interrupt its turn (only while one runs), close its stdin, and signal it only if it lingers. */
  const end = async (p: CodexProcess, why: CodexEnding): Promise<number | null> => {
    if (p.exited) return p.exitCode;
    p.ending ??= why;
    if (p.turn) {
      await request(p, "turn/interrupt", { threadId: p.thread, turnId: p.turn.id }, INTERRUPT_MS).catch((error: unknown) => {
        ctx.startLog(p.launchId, `turn/interrupt: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    closeChildInput(p.proc.stdin);
    const code = await Promise.race([p.ended, Bun.sleep(STOP_MS).then(() => null)]);
    if (code !== null) return code;
    kill(p, "SIGTERM");
    return Promise.race([
      p.ended,
      Bun.sleep(2_000).then(() => {
        kill(p, "SIGKILL");
        return null;
      }),
    ]);
  };

  const nameOf = (launch: InboxLaunchRecord) => {
    const root = threads?.rootOf(launch.id);
    // A reply's launch takes its thread's name.
    const head = root ? (threads!.store.message(root.thread_id) ?? root) : null;
    return head?.thread_name ?? head?.subject ?? "Inbox";
  };

  let choiceKey: string | null = null;
  /** The `codex` the last passing `available()` check found, and its version: what a model refusal's note names. */
  let checked: CodexRan | null = null;
  const choiceLists = launchChoiceCache(async () => {
    const e = await ctx.environment();
    const path = e.which("codex");
    if (!path) return null;
    const home = homeEnv();
    const argv = launchCliArgv([path, "app-server"], ctx.platform, e.which);
    return listCodexModels(argv, { ...codexSpawnEnv(e.env as LaunchEnv, dataDirArg()), ...(home ? { CODEX_HOME: home } : {}) }, ctx.homeDir, LAUNCH_CHOICES_RUN_MS, ctx.platform);
  });

  /** `notFull`: Codex refused full permissions on this resume and runs without them; the record says so from now on. */
  type ResumeResult = LaunchHostResult & { failure: { code: StartCode; text: string } | null; notFull?: true; /** Open in Terminal called it off. */ handoff?: true };
  const nothing = (text: string): ResumeResult => ({ exitCode: 0, text, failure: null });

  /**
   * A new app-server on the launch's thread (`thread/resume`); `replace`: in place of one that is ready (its turn over),
   * else that one stays.
   */
  const resumeOn = async (launch: InboxLaunchRecord, replace: boolean): Promise<ResumeResult> => {
    const thread = launch.session_ref!;
    if (spawning.has(thread)) return nothing("starting already");
    const old = running(thread);
    if (old?.ready && !replace) return nothing("already running here");
    // Marked before the first await: a Stop, Delete or Open in Terminal from now on cancels this restart.
    let finish!: () => void;
    const mark: CodexSpawning = { cancel: null, done: new Promise<void>((done) => (finish = done)) };
    spawning.set(thread, mark);
    try {
      if (old) await end(old, "restart");
      // A cut turn's app-server (the last Inbox's) is gone before the thread resumes: Codex allows one writer per thread.
      const cut = replace ? undefined : goOn.get(thread);
      if (cut) await acpTurnProcessGone(cut, () => mark.cancel !== null, (line) => ctx.startLog(launch.id, line));
      const login = await ctx.loginEnv().catch((): LaunchEnv => ({}));
      const calledOff = (text: string): ResumeResult => ({ ...nothing(`${mark.cancel === "stop" ? "stopped" : "opened in Terminal"} during the restart: ${text}`), ...(mark.cancel === "handoff" ? { handoff: true as const } : {}) });
      if (mark.cancel) return calledOff("nothing started");
      const result = await spawnCodex(launch, thread, nameOf(launch), login, () => mark.cancel !== null);
      if (mark.cancel) {
        const p = running(thread);
        if (p) await end(p, mark.cancel);
        return calledOff(p ? "ended as it came up" : "nothing started");
      }
      if (!result.ok) return { exitCode: 1, text: result.output, failure: { code: result.code ?? "failed", text: result.text } };
      const done = { ...nothing(`codex app-server, thread/resume ${thread}: ready`), ...(result.refusedFull !== undefined ? { notFull: true as const } : {}) };
      // Its turn was cut short by the Inbox's exit: it goes on, as the first turn here (a waiting reply comes after).
      const p = running(thread);
      if (replace || !p || !goOn.delete(thread)) return done;
      p.pickup = true;
      const started: Rpc = await request(p, "turn/start", { threadId: thread, input: [{ type: "text", text: RESTART_WORDS, text_elements: [] }] }).catch((error: unknown) => {
        delete p.pickup;
        ctx.startLog(launch.id, `the cut turn's turn/start: ${error instanceof Error ? error.message : String(error)}`);
        return {};
      });
      const id = started.turn?.id;
      if (typeof id === "string" && !p.turn && id !== p.endedTurn && started.turn?.status === "inProgress" && started.turn?.startedAt !== null) turnTo(p, { id, since: Date.now() });
      return { ...done, text: `${done.text}, its cut turn goes on` };
    } catch (error) {
      // Never a go-on that fails every later start: the reply and Try again then start the thread as usual.
      if (!replace) goOn.delete(thread);
      throw error;
    } finally {
      // Stopped or opened in Terminal meanwhile: the cut turn is the person's now.
      if (mark.cancel && !replace) goOn.delete(thread);
      spawning.delete(thread);
      finish();
    }
  };

  const host = {
    agent: INBOX_CODEX_HOST,
    name: INBOX_CODEX_NAME,
    connector: "Inbox MCP server",
    // Of a login-shell read: where Codex keeps its config, login and threads.
    shellNames: ["CODEX_HOME"],

    /**
     * `codex` on the plain env's PATH and new enough, the person's Codex has Plannotator's Inbox MCP entry (in
     * `CODEX_HOME/config.toml`, or in a trusted project's `.codex/config.toml` layers when `folders` are checked),
     * and Codex has a login or a provider that requires no OpenAI account.
     */
    async available(folders: readonly string[] = []): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = e.which("codex");
      if (!path) return { ok: false, missing: true, reason: "codex is not on the Inbox's PATH", code: "missing" };
      const codexDir = codexHomeDir();
      const globalRead = readAgentFile(join(codexDir, "config.toml"));
      const config = parseConfig(globalRead.kind === "file" ? globalRead.text : null);
      if (!codexInboxMcpConfigured(config, folders, ctx.platform, codexDir)) {
        return { ok: false, missing: false, reason: "Plannotator's Inbox is not connected to Codex (Settings → Agents)", code: "tool_off" };
      }
      const argv = (...args: string[]) => launchCliArgv([path, ...args], ctx.platform, e.which);
      let reported: string;
      try {
        reported = (await (ctx.platform === "win32" ? e.run(argv("--version"), { timeoutMs: 10_000 }) : agentVersionRun(e, path, { timeoutMs: 10_000 }))).stdout;
      } catch (error) {
        return { ok: false, missing: false, reason: error instanceof Error ? error.message : String(error) };
      }
      const version = parseCodexCliVersion(reported);
      const shown = version?.join(".") ?? null;
      if (!shown || !versionAtLeast(shown, CODEX_LAUNCH_MIN_VERSION)) return { ok: false, missing: false, reason: `Codex ${shown ?? "?"} is older than ${CODEX_LAUNCH_MIN_VERSION}`, code: "too_old" };
      choiceKey = `${path}@${shown}`;
      checked = { path, version: shown };
      const home = homeEnv();
      const loginKey = `${path}\n${home ?? ""}`;
      const check = loginChecks.get(loginKey) ?? e.run(argv("login", "status"), { timeoutMs: 10_000, ...(home ? { env: { CODEX_HOME: home } } : {}) }).finally(() => loginChecks.delete(loginKey));
      loginChecks.set(loginKey, check);
      const status = await check;
      if (codexLoginStatusSignedOut(status)) {
        // Codex's own account answer, for a provider that needs no OpenAI account: the same `codex` and home as the
        // checks above. It starts an app-server each time this check runs (the engine's 30 s answer, again each time
        // To opens while Codex is not ready), only while `codex login status` says signed out.
        const account = createInboxCodexAccount({
          environment: () => ({ ...e, env: { ...e.env, ...(home ? { CODEX_HOME: home } : {}) }, which: (command) => (command === "codex" ? path : e.which(command)) }),
          dataDir: ctx.dataDir,
          extraClis: [],
          ...(ctx.platform === "win32" ? { launchArgv: (path: string, args: string[]) => launchCliArgv([path, ...args], ctx.platform, e.which) } : {}),
        });
        try {
          if ((await account.read()).state !== "signed_in") return { ok: false, missing: false, reason: "Codex isn't signed in", code: "signed_out" };
        } finally {
          account.stop();
        }
      }
      return { ok: true, version: shown };
    },

    choices: () => choiceLists(choiceKey),

    /** Settings → Agents' full permissions switch, once the person turned it on (never set: Codex's own config). */
    startOf: () => launchSettingStartOf(ctx),
    /** An app-server never refuses a folder: its trust only decides Codex's own defaults there. */
    trusts: () => true,

    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv }) {
      const result = await spawnCodex(launch, null, input.name, input.login, () => false);
      if (!result.ok) {
        ctx.startLog(launch.id, result.output);
        return { ok: false as const, code: result.missing ? ("missing" as const) : ("failed" as const), text: result.text };
      }
      return { ok: true as const, session: result.thread, ref: result.thread, ...(result.refusedFull !== undefined ? { notFull: true as const } : {}) };
    },

    /** What this Inbox's processes say: running (busy or idle), stopped once one ended, absent when none ran here. */
    async sessions() {
      return (ref: string) => {
        const p = procs.get(ref);
        if (!p) return "absent" as const;
        return p.exited ? { status: null, state: "stopped", waitingFor: null } : { status: p.turn ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    /** The thread's app-server, once the thread is loaded on it: busy while a turn runs; every message it writes counts. */
    live(session: string): LaunchLive | null {
      if (upgrading.has(session)) return { busy: true, busySince: null, polls: polls.get(session) ?? 0 };
      const p = running(session);
      if (!p || !p.ready) return null;
      return { busy: p.turn !== null, busySince: p.turn?.since ?? null, polls: polls.get(session) ?? 0, lastOutputAt: p.outputAt ?? null, callOpen: p.openItems.size > 0, ...(p.turned ? { turned: true } : {}) };
    },

    /** The failure its last turn's `turn/completed` said (its note is already in the thread), on this Inbox's process. */
    turnError(_launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      return running(session)?.failed ?? null;
    },

    /** A new app-server on the thread (`thread/resume`): the waiting reply then goes in as a turn (`deliver`). */
    resume: (launch: InboxLaunchRecord): Promise<ResumeResult> => resumeOn(launch, false),

    /**
     * The wake's text as a turn: `turn/start` (steered into a turn that runs, or queued after it), or, when Codex
     * refuses a second turn, `turn/steer`. A restart under way is waited for. No answer in time: it may have gone, and
     * is never sent again (`uncertain`). One Codex holds is delivered once it is in the thread, and not if the process
     * ends first (`how.queued` names the turn; `how.again`, the turn an earlier one held it for). After a failed turn, an upgraded `codex` takes it: the thread
     * moves to a new app-server first (a model the old one was too old for failed every retry on 2026-12-14).
     */
    async deliver(launch: InboxLaunchRecord, given: string | LaunchTurnText, signal: AbortSignal, itemId?: string, how?: { now?: boolean; again?: string; queued?: (turn: string) => void }, wakes = 2): Promise<LaunchHostDelivery> {
      const thread = launch.session_ref;
      if (!thread) return { failed: "the thread has not started" };
      const under = spawning.get(thread);
      if (under) await under.done;
      const before = running(thread);
      if (before?.ready && !before.turn && !before.asleep && (await Promise.race([before.proc.up?.(), new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))])) === "over") await Bun.sleep(0);
      let opened = false;
      if (before?.ready && !before.turn && (before.asleep || (before.failed && (await upgraded(before).catch(() => false)))) && running(thread) === before && !before.ending && !before.turn && !spawning.has(thread) && !signal.aborted) {
        upgrading.add(thread);
        try {
          const moved = await resumeOn(launch, true);
          ctx.startLog(launch.id, `${before.asleep ? "Its machine woke" : "Codex was upgraded"}: ${moved.failure?.text ?? moved.text}`);
          opened = moved.handoff === true;
          // As after a start: the record stops saying Full permissions.
          const root = moved.notFull ? threads?.rootOf(launch.id) : null;
          if (root?.launch?.full_permissions && root.to && root.launch.session_ref) threads!.store.settleLaunch(root.id, { to: root.to, session_ref: root.launch.session_ref, not_full: true });
        } finally {
          upgrading.delete(thread);
        }
      }
      const p = running(thread);
      if (opened || (p ?? before)?.ending === "handoff") return "handoff";
      if (!p?.ready) return { failed: "Codex is not running" };
      if (signal.aborted) return { failed: "stopped" };
      const turn = typeof given === "string" ? { text: given, item: itemId } : given();
      if (!turn) return "hold";
      const { item } = turn;
      /** Each start costs the person, so it is not tried without end: it has stopped, and their next reply starts it again. */
      const gaveUp = async (): Promise<"hold"> => {
        kill(p);
        await Promise.race([p.ended, Bun.sleep(STOP_MS)]);
        return "hold";
      };
      /** The same words again: the process did not last until it had them. */
      const again = (text: string) => (wakes > 0 ? host.deliver(launch, item === undefined ? text : () => ({ text, item }), signal, itemId, undefined, wakes - 1) : gaveUp());
      const note = launch.boat && ctx.boat ? await ctx.boat.beforeTurn(launch) : null;
      if (p.asleep) return again(note ? `${note}\n\n${turn.text}` : turn.text);
      const text = note ? `${note}\n\n${turn.text}` : turn.text;
      // Its first line names the item: in the turn an earlier app-server held it for, or a later one, it went in.
      const head = turn.text.split("\n")[0]!;
      const from = how?.again ? (p.history?.findIndex((one) => one.id === how.again) ?? -1) : -1;
      if (from >= 0 && head && p.history!.slice(from).some((one) => one.words.some((words) => sameItem(words, head)))) {
        ctx.startLog(launch.id, `deliver: already in the thread, not sent again: ${head.slice(0, 200)}`);
        return "delivered";
      }
      // Codex may hold it in memory first (`CodexHeld`), watched from before the send: it can show the words before its answer.
      const hold: CodexHeld | null = how?.queued && head ? { head, seen: false } : null;
      if (hold) (p.held ??= new Set()).add(hold);
      /**
       * Until Codex shows it is in the thread, on record (`how.queued`): an Inbox that ends first gives it back. Not on
       * boat: its app-server, and what it holds, outlive this Inbox, so giving it back would send it twice.
       */
      const inThread = (id: string, steered: boolean): Promise<boolean> => {
        if (!p.proc.detach) how!.queued!(id);
        return new Promise<boolean>((settle) => {
          const done = (value: boolean) => {
            hold!.settle = undefined;
            signal.removeEventListener("abort", off);
            settle(value);
          };
          const off = () => done(false);
          Object.assign(hold!, { turn: id, steered, settle: done });
          signal.addEventListener("abort", off, { once: true });
          if (hold!.seen) done(true);
          else if (p.exited || signal.aborted) done(false);
          else if (id === p.endedTurn) done(steered ? false : p.begun?.has(id) === true);
        });
      };
      const notIn = (steered: boolean): LaunchHostDelivery => (p.ending === "handoff" ? "handoff" : { failed: steered ? "Codex ended before its turn took the words" : "Codex ended before it started the turn" });
      const input = [{ type: "text", text, text_elements: [] }];
      // The turn's item, for its failure's Try again (a steered one: the turn's latest).
      // A turn whose `turn/completed` was read first (the same stdout chunk) is over: nothing is kept for it, and the
      // failure it ended in, if any, is the item's.
      const forTurn = (id: unknown) => {
        if (typeof id !== "string") return;
        if (id !== p.endedTurn) {
          (p.items ??= new Map()).set(id, item ?? null);
          if (p.turn) keepTurn(p);
        }
        else if (p.failed?.item === null) p.failed = { ...p.failed, item: item ?? null };
      };
      try {
        const started = await request(p, "turn/start", { threadId: thread, input });
        const id = started.turn?.id;
        const steered = typeof id === "string" && (p.begun?.has(id) === true || p.turn?.id === id);
        forTurn(id);
        if (typeof id === "string" && id !== p.endedTurn && !p.turn && started.turn?.status === "inProgress" && started.turn?.startedAt !== null) turnTo(p, { id, since: Date.now() });
        threads?.onChange();
        // Steered into the running turn (its id: Codex's answer while a turn runs), or a turn that started before its
        // answer was read: in once Codex shows the words. Queued behind it (a new id, not started): in once it starts.
        if (hold && !hold.seen && typeof id === "string") {
          if ((steered || started.turn?.startedAt === null) && !(await inThread(id, steered))) return notIn(steered);
        }
        return "delivered";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof RpcError && error.timedOut) return { uncertain: message };
        if (p.ending === "handoff") return "handoff";
        if (p.asleep && !signal.aborted) return again(text);
        if (p.turn && !p.exited && !signal.aborted) {
          try {
            const steered = p.turn.id;
            await request(p, "turn/steer", { threadId: thread, expectedTurnId: steered, input });
            if (p.turn?.id === steered) forTurn(steered);
            if (hold && !hold.seen && !(await inThread(steered, true))) return notIn(true);
            return "delivered";
          } catch (steer) {
            if (steer instanceof RpcError && steer.timedOut) return { uncertain: steer.message };
            return { failed: `${message}; turn/steer: ${steer instanceof Error ? steer.message : String(steer)}` };
          }
        }
        return { failed: message };
      } finally {
        if (hold) p.held?.delete(hold);
      }
    },

    /** The turn is interrupted (while one runs) and the process ends; a restart under way is cancelled and waited for. */
    async stop(ref: string): Promise<LaunchHostResult> {
      const cut = goOn.get(ref);
      if (cut) clearAcpTurn(cut.dir);
      goOn.delete(ref);
      const mark = spawning.get(ref);
      if (mark) mark.cancel = "stop";
      const p = running(ref);
      const code = p ? await end(p, "stop") : null;
      if (mark) {
        await mark.done;
        return { exitCode: 0, text: "stopped during a restart: nothing left running" };
      }
      if (!p) return { exitCode: 0, text: "not running in this Inbox" };
      return { exitCode: code ?? 1, text: code === null ? "did not end; killed" : `ended ${code}` };
    },
    /** Codex keeps its threads (its own history and `codex resume`): nothing to remove. */
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: "Codex keeps its own threads" }),
    /** Codex keeps its sessions by date, not by folder: nothing of a scratch folder's to purge. */
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: "Codex keeps its sessions by date, not by folder" }),

    /** Only while no app-server of this Inbox runs the thread (one Codex writes it at a time), and never one on boat: no Codex here has it. */
    attach(launch: InboxLaunchRecord): string | null {
      const thread = launch.session_ref;
      if (!thread || launch.boat || running(thread) || spawning.has(thread)) return null;
      return codexAttachCommand(launch.folder, thread, ctx.platform);
    },
    /**
     * Open in Terminal: `codex resume` on the thread. With the Inbox's app-server running, it ends first (its turn
     * interrupted) and the command waits for it; a restart under way is cancelled.
     */
    takeUpAgain: () => again(),
    terminal(launch: InboxLaunchRecord): string {
      const thread = launch.session_ref;
      // The thread is the person's in Terminal now: no turn of it goes on by itself, now or after a restart.
      clearAcpTurn(ctx.launchDir(launch.id));
      if (thread) goOn.delete(thread);
      if (!thread) return ctx.platform === "win32" ? powerShellInFolder(launch.folder, "codex") : `cd ${shellQuote(launch.folder)} && codex`;
      const mark = spawning.get(thread);
      if (mark && mark.cancel === null) mark.cancel = "handoff";
      const p = running(thread);
      const attach = codexAttachCommand(launch.folder, thread, ctx.platform);
      if (!p) return attach;
      void end(p, "handoff");
      if (ctx.platform === "win32") return powerShellOnceEnded(p.proc.pid!, attach);
      return codexHandoffCommand(launch.folder, thread, p.proc.pid!);
    },

    /** An earlier Inbox closed (or died) during a turn of the thread: its next `resume` tells it to go on (as `turnCut` in inbox-launch-acp.ts). */
    turnCut(launch: InboxLaunchRecord): boolean {
      const ref = launch.session_ref;
      const dir = ctx.launchDir(launch.id);
      const record = ref ? takeAcpTurn(dir, ref) : null;
      if (!ref || !record) return false;
      if (record.goOn) {
        // Kept, so a later start still knows; the next turn writes over it, a Stop removes it.
        markAcpTurn(dir, record);
        lost.add(ref);
        return false;
      }
      goOn.set(ref, { ...record, dir });
      return true;
    },

    turnLost: (launch: InboxLaunchRecord): boolean => !!launch.session_ref && lost.has(launch.session_ref),

    /** No app-server of this Inbox runs the thread (it ended, or never ran here), and no restart is under way. */
    processEnded(ref: string): boolean {
      return !running(ref) && !spawning.has(ref);
    },

    /** Codex's approvals on the permission card, answered on the app-server that asked. */
    permissions(context: LaunchPermissionContext) {
      threads = context;
      permissions = createCodexPermissions({
        ...context,
        log: context.log ?? ctx.log,
        respond: (target, id, result) => !target.exited && write(target as CodexProcess, { id, result }),
        steer: (target, turnId, text) => {
          const p = target as CodexProcess;
          if (!p.exited) void request(p, "turn/steer", { threadId: p.thread, expectedTurnId: turnId, input: [{ type: "text", text, text_elements: [] }] }).catch(() => undefined);
        },
        running: (thread) => running(thread) !== null,
        hearingAgain: (thread) => {
          const p = running(thread);
          return !!p?.takenUp && p.turn !== null;
        },
      });
      takeUp(context.roots());
      again = () => takeUp(context.roots());
      return permissions;
    },

    /** The words after "Codex stopped." when the person did not press Stop: why this thread is not running. */
    stoppedNote(launch: InboxLaunchRecord): string | null {
      const thread = launch.session_ref;
      if (!thread) return null;
      const p = procs.get(thread);
      if (p?.exited && p.ending === null) return `Codex ended on its own (exit ${p.exitCode ?? "unknown"}). Your reply continues it.`;
      if (p?.exited && p.ending === "handoff") return "It was opened in Terminal. Your reply continues it here once Codex there has quit.";
      return CODEX_STOPPED_NOTE;
    },

    /** The Inbox stops: every process's stdin closes (Codex ends its turn and exits); a restart under way starts nothing. */
    close() {
      for (const mark of spawning.values()) mark.cancel = "stop";
      for (const p of procs.values()) {
        if (p.exited) continue;
        // On boat it goes on without this Inbox: the next one takes up its turn, and an idle one sleeps with its machine.
        if (p.proc.detach) {
          p.proc.detach();
          continue;
        }
        p.ending ??= "close";
        closeChildInput(p.proc.stdin);
        const timer = setTimeout(() => {
          kill(p, "SIGTERM");
        }, 2_000);
        (timer as { unref?: () => void }).unref?.();
      }
    },
  } satisfies LaunchHost;
  return host;
}
