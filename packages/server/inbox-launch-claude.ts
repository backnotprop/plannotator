/**
 * The Claude Code host for launch (PLAN "Claude: start, env, permissions"):
 * `createClaudeLaunchHost`, the `LaunchHost` (inbox-launch-host.ts) the
 * engine holds as `claude-code`, built on `createClaudeHost`, the CLI calls.
 * Its permission hook, key and leases are inbox-launch-claude-permission.ts.
 *
 * Claude's own supervisor keeps the session alive (`claude --bg`); this file
 * only asks it to start, stop, respawn and remove one, and reads its state
 * with `claude agents --json --all`. The session connects through the mod's
 * bridge poll, which says whether it is live and busy. Contract recorded in
 * `.ops/work/bg-test/RESULTS.md` and `bg-perm-test/RESULTS.md`:
 *
 * - `--bg` takes no prompt here (the first turn is the Inbox's own wake) and
 *   ignores `--session-id`, so the short id comes from its stdout
 *   (`backgrounded · <8 hex> · <name> …`) and the full id from
 *   `agents --json --all --cwd <folder>`, matched as a prefix.
 * - Everything we pass lives in the per-launch settings FILE, never as a
 *   variadic flag (they swallow arguments) and never inline (values in `ps`),
 *   but `--model` and `--effort`: `claude respawn` keeps them, and
 *   `--effort max` exists only as a flag (`effortLevel` stops at xhigh).
 * - `stop` leaves `done` and drops the session from the list without `--all`.
 *
 * Every run goes through `AgentEnvironment` (packages/server/inbox-agents.ts):
 * its own process group, no stdin, a time limit. On the limit only the CLI
 * itself is killed, never its group: a start or a respawn may be the call that
 * starts the person's shared supervisor (`claude daemon run`), and killing
 * that would end every background session they have. Tests put a fake
 * `claude` first on PATH (tests/helpers/fake-claude/).
 */

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { statAhead } from "@plannotator/shared/stat-ahead";
import { basename, dirname, join, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { inboxLaunchFullPermissions } from "@plannotator/core/inbox-permission";
import { CLAUDE_CODE_MOD_MIN_VERSION, claudeCodeTooOldForMod, type InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { getDefaultPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { INBOX_TOOL_NAME } from "@plannotator/shared/inbox/connection";
import { placeKey, readAgentFile, samePlace } from "./agent-files";
import {
  agentVersionRun,
  claudeBypassSetup,
  claudeConfigDir,
  claudeCodeInboxToolOn,
  claudeCodePluginEnabled,
  CLAUDE_JSON_MAX_BYTES,
  claudeGlobalConfigPath,
  createAgentEnvironmentFor,
  type AgentEnvironment,
  type AgentRunResult,
  type ClaudeProjectSettingsDirs,
} from "./inbox-agents";
import { launchChoiceArgs, parseClaudeChoices } from "@plannotator/core/inbox-launch-choice";
import { LAUNCH_CHOICES_RUN_MS, launchChoiceCache } from "./inbox-launch-choice";
import { claudeSettingsFilePath, claudeSettingsSignIn, mergeClaudeLaunchSettings, readClaudeSettingsFile, type ClaudeSettingsFileRead } from "./inbox-launch-claude-settings-file";
import { CLAUDE_NAME, createLaunchPermissions, launchPermissionHooks, launchWaitingHooks } from "./inbox-launch-claude-permission";
import { acceptClaudeTrust, claudeTrustKey, claudeTrustReading, hasGit } from "./inbox-launch-claude-trust";
import { CLAUDE_SKIP_PERMISSIONS_ENV, LAUNCH_DATA_DIR_ENV, launchSettingsEnv, launchSpawnEnv, launchStartOf, shellSkipsPermissions, type LaunchEnv } from "./inbox-launch-env";
import { claudeRulePathOf, claudeWindowsTrustKeys, powerShellInFolder, powerShellQuote } from "./inbox-launch-windows";
import { launchUploadsDir, type LaunchAvailability, type LaunchHost, type LaunchHostContext, type LaunchHostResult, type LaunchSessions, type LaunchSuperReader, type LaunchTrustOffer, type LaunchTrustTarget, type LaunchTurnError } from "./inbox-launch-host";
import { mayHold, sameConversationStore, sawConversation } from "./inbox-launch-conversation";

/**
 * The first Claude Code with `--bg`, `agents --json`, `respawn` as tested. Below it the To row is not offered, unless
 * the plugin's mod is on and Claude Code is below the mod's own floor too (CLAUDE_CODE_MOD_MIN_VERSION, 2.1.287, lower):
 * then the row is held (`held`), and it names the higher of the two floors, the one that makes Start work.
 */
export const CLAUDE_LAUNCH_MIN_VERSION = "2.1.314";

/** What a held Claude Code must update to: the higher of the mod's floor and launch's (`held.needs`). */
const CLAUDE_HELD_NEEDS = versionAtLeast(CLAUDE_CODE_MOD_MIN_VERSION, CLAUDE_LAUNCH_MIN_VERSION) ? CLAUDE_CODE_MOD_MIN_VERSION : CLAUDE_LAUNCH_MIN_VERSION;

/** What decides where Claude's own files are (`claudeConfigDir`, `claudeGlobalConfigPath`). */
const CLAUDE_FILES_ENV = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_CUSTOM_OAUTH_URL"] as const;

const START_TIMEOUT_MS = 30_000;
const COMMAND_TIMEOUT_MS = 15_000;
/**
 * What is kept of `claude agents --json --all`'s output. `--all` lists every session Claude ever ran in the background
 * that was not removed, about 260 bytes each: 274 of them made 72 KB on one machine, past the 64 Ki every
 * other call keeps, and the cut JSON read as no host at all. 32 Mi is about 120 000 sessions.
 */
export const CLAUDE_AGENTS_OUTPUT_CAP = 32 * 1024 * 1024;
/**
 * Set for `claude agents --json --all` alone, so it never renews the person's login. With the login due (its last
 * 5 minutes, or lapsed), that command starts the renewal, which uses up the single-use refresh token, and exits before
 * it saves the new login: the next session is signed out (every try on Linux, 2.1.301 to 2.1.346; on a Mac it began
 * one but exited before sending it). A token in the env stands in for the saved login, so nothing is renewed; the list
 * is read from files and stays the same. Safe here because the list does not start the supervisor (run on 2.1.346);
 * never for a call that may start it or a session (`--bg`, `respawn`): those would try to sign in with it.
 */
export const CLAUDE_LIST_ENV = { CLAUDE_CODE_OAUTH_TOKEN: "plannotator-placeholder-not-a-login" } as const;
/** How long a signed-in (or unreadable) `claude auth status` answer is kept. */
export const CLAUDE_AUTH_TTL_MS = 30_000;
/** A signed-out one, briefly: compose's reads don't run the CLI each time, and signing in shows within seconds. */
export const CLAUDE_AUTH_SIGNED_OUT_TTL_MS = 5_000;
/**
 * Ways a launched session signs in that `claude auth status`, run with the Inbox's env, may not see: a token or an
 * API key exported in the login shell, or a cloud provider. With one set, a signed-out answer is not believed.
 */
export const CLAUDE_OTHER_SIGN_IN_ENV = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const;

/**
 * What `claude auth status` says: `signed_out` only when it says so plainly (JSON `loggedIn: false`, or the words "not
 * logged in" or "not signed in"). Anything else, a timeout, a CLI that has no such command, or output it can't read,
 * is `unknown`, which never stops a start: a check that can't read the answer must not take launch away.
 */
export function claudeAuthState(result: AgentRunResult): "signed_in" | "signed_out" | "unknown" {
  if (result.timedOut || result.exitCode === 127) return "unknown";
  const out = result.stdout.trim();
  // Words, as an older or newer CLI may print: signed out only with a failing exit, signed in only with exit 0.
  try {
    const parsed = JSON.parse(out) as unknown;
    if (parsed && typeof parsed === "object" && typeof (parsed as { loggedIn?: unknown }).loggedIn === "boolean") {
      return (parsed as { loggedIn: boolean }).loggedIn ? "signed_in" : "signed_out";
    }
  } catch {
    // Not JSON.
  }
  if (result.exitCode !== 0 && /\bnot (logged|signed) in\b/i.test(out)) return "signed_out";
  if (result.exitCode === 0 && !/\bnot (logged|signed) in\b/i.test(out) && /\b(logged|signed) in\b/i.test(out)) return "signed_in";
  return "unknown";
}

/** The short id and name `claude --bg` printed, or null. */
export function parseBackgrounded(stdout: string): { short: string; name: string } | null {
  const match = /backgrounded · ([0-9a-f]{8}) · ([^\n]*?)(?: \(idle[^\n]*\))?\s*$/m.exec(stripVTControlCharacters(stdout));
  return match ? { short: match[1]!, name: match[2]!.trim() } : null;
}

/** `2.1.314 (Claude Code)` → `2.1.314`. */
export function parseClaudeVersion(stdout: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(stdout)?.[0] ?? null;
}

export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/** One entry of `claude agents --json`, the fields we read. */
export interface ClaudeAgent {
  id: string;
  sessionId: string;
  /** Its process, listed only while that is alive (as `status` is). */
  pid: number | null;
  status: string | null;
  state: string | null;
  waitingFor: string | null;
}

export function parseAgentsJson(stdout: string): ClaudeAgent[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  return parsed.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const e = entry as Record<string, unknown>;
    const sessionId = text(e.sessionId);
    if (!sessionId) return [];
    return [{ id: text(e.id) ?? sessionId.slice(0, 8), sessionId, pid: typeof e.pid === "number" && e.pid > 0 ? e.pid : null, status: text(e.status), state: text(e.state), waitingFor: text(e.waitingFor) }];
  });
}

/** The entry whose short id is `short`: its `id`, else the one `sessionId` it prefixes. Null when none or ambiguous. */
export function agentByShort(agents: readonly ClaudeAgent[], short: string): ClaudeAgent | null {
  const exact = agents.filter((agent) => agent.id === short);
  if (exact.length === 1) return exact[0]!;
  const prefixed = agents.filter((agent) => agent.sessionId.startsWith(short));
  return prefixed.length === 1 ? prefixed[0]! : null;
}

/** A live process's `status`, and the `state`s of a session in the middle of something ("running" is an earlier CLI's word). */
const LIVE_STATUS = new Set(["busy", "waiting", "idle"]);
const LIVE_STATE = new Set(["working", "blocked", "running"]);
/**
 * Whether `short` names exactly the session `sessionId`, and its process runs now. Only what the list says outright
 * counts: an entry without its process, its status or a known state, or a second one the short id could mean, is a no.
 */
export function claudeRunsNow(agents: readonly ClaudeAgent[], short: string, sessionId: string): boolean {
  const named = agents.filter((agent) => agent.id === short || agent.sessionId === sessionId || agent.sessionId.startsWith(short));
  const [agent] = named;
  return named.length === 1 && agent!.id === short && agent!.sessionId === sessionId && agent!.pid !== null && LIVE_STATUS.has(agent!.status ?? "") && LIVE_STATE.has(agent!.state ?? "");
}

export type ClaudeStartFailure = { code: "untrusted" | "failed"; text: string };

/** The permission mode a launch starts in: bypass (full permissions), auto, or null (the person's own `defaultMode`, no flag). */
export type ClaudeLaunchMode = "bypassPermissions" | "auto" | null;

/**
 * A start a CLI refused for `--permission-mode auto`: Claude's own refusal of the flag's value
 * (`error: option '--permission-mode <mode>' argument 'auto' is invalid.`), a CLI without auto mode.
 * Such a start is made again with no `--permission-mode`, in default mode.
 */
export function refusedForMode(result: Pick<AgentRunResult, "exitCode" | "timedOut" | "stdout" | "stderr">): boolean {
  if (result.exitCode === 0 || result.timedOut) return false;
  return /option '--permission-mode <mode>' argument 'auto' is invalid/.test(`${result.stderr}\n${result.stdout}`);
}

/** Why `claude --bg` did not start a session, in words for the run line (screen 14). */
export function startFailureOf(result: Pick<AgentRunResult, "exitCode" | "timedOut" | "stdout" | "stderr">, folder: string): ClaudeStartFailure {
  const output = `${result.stderr}\n${result.stdout}`;
  if (/workspace not trusted|not a trusted/i.test(output)) {
    return { code: "untrusted", text: `${folder} isn't a trusted folder yet.` };
  }
  if (result.timedOut) return { code: "failed", text: "Claude Code took too long to start." };
  const line = output.split("\n").map((l) => l.trim()).find((l) => l && !/^Starting background service/.test(l));
  return { code: "failed", text: line ? line.slice(0, 300) : `claude exited with code ${result.exitCode}.` };
}

/** POSIX single-quoted. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The command that opens the session in a terminal (the ⋯ menu's Copy attach command): PowerShell's on Windows. */
export function claudeAttachCommand(folder: string, short: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellInFolder(folder, `claude attach ${powerShellQuote(short)}`);
  return `cd ${shellQuote(folder)} && claude attach ${short}`;
}

// ── Workspace trust, as Claude Code keys it (code.claude.com/docs permissions, "workspace trust"; the launch's
// real-CLI runs on 2.1.314: a plain child folder started under a trusted plain parent, and a child that was its
// own repository was refused under one). `--bg` and a restart both check it; an interactive `claude` accepts it,
// and so does the run line's Trust folder (inbox-launch-claude-trust.ts). ──

type TrustTable = Record<string, { hasTrustDialogAccepted?: unknown } | undefined>;
/** The last `projects` table read, per config path, kept while the file (inode, mtime, size) stays: compose asks every 5 s. */
const trustTables = new Map<string, { key: string; table: TrustTable | null }>();
function trustTableOf(path: string): TrustTable | null {
  let key: string;
  try {
    const stat = statSync(path);
    key = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    trustTables.delete(path);
    return null;
  }
  const cached = trustTables.get(path);
  if (cached && cached.key === key) return cached.table;
  let table: TrustTable | null = null;
  const global = readAgentFile(path, CLAUDE_JSON_MAX_BYTES);
  if (global.kind === "file") {
    try {
      const projects = (JSON.parse(global.text) as { projects?: unknown }).projects;
      if (projects && typeof projects === "object") table = projects as TrustTable;
    } catch {
      // Unreadable: not trusted.
    }
  }
  trustTables.set(path, { key, table });
  return table;
}

/**
 * Whether Claude Code trusts `folder`: in a git repository, through the repository root's own entry only (a
 * parent's trust never covers a nested repository), or for a linked worktree its main checkout's; outside one, the
 * folder's or any folder's above it. Paths compare as Claude keys them (`claudeTrustKey`: physical, NFC). Read from
 * `projects[<path>].hasTrustDialogAccepted` in its global config. Read only. Unreadable: not trusted.
 */
export function claudeTrustsFolder(e: AgentEnvironment, folder: string): boolean {
  const table = trustTableOf(claudeGlobalConfigPath(e));
  if (!table) return false;
  if (trustedIn(table, claudeTrustKey(folder))) return true;
  for (let dir = placeKey(folder); ; dir = dirname(dir)) {
    if (trustedIn(table, dir.normalize("NFC"))) return true;
    // A repository's root: only its own entry counts.
    if (existsSync(join(dir, ".git"))) return false;
    if (dirname(dir) === dir) return false;
  }
}

/** Whether `key` is trusted in Claude's table: on Windows under any form Claude has written it (`claudeWindowsTrustKeys`). */
function trustedIn(table: TrustTable, key: string, platform: NodeJS.Platform = process.platform): boolean {
  const keys = platform === "win32" ? claudeWindowsTrustKeys(key) : [key];
  return keys.some((each) => table[each]?.hasTrustDialogAccepted === true);
}

/**
 * Where a launch's trust is accepted (its untrusted failure names it; Open in Terminal runs `claude` there). A
 * scratch folder: the scratch root, so one trust covers every plain folder in it; but one the agent made a
 * repository (`git init`) is keyed on its own root, which the root's trust does not cover.
 */
export function claudeTrustFolder(folder: string, scratch: boolean): string {
  return scratch && !existsSync(join(folder, ".git")) ? dirname(folder) : folder;
}

/**
 * The repository a folder sits in below its root (a `.git` in a folder above it), or null. `claude purge <folder>`
 * there also drops that repository's own `~/.claude.json` entry (its trust, history and MCP servers; the purge
 * smoke on 2.1.314), so a scratch folder inside one is never purged.
 */
export function claudeRepositoryAbove(folder: string): string | null {
  for (let dir = dirname(folder); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Where Claude Code reads a launch folder's project settings: the shared `.claude/settings.json` in the folder it
 * starts in, and the local `.claude/settings.local.json` at the repository's root (a linked worktree's main
 * checkout), or in the folder itself outside a repository, when that root is home, and on Windows.
 */
export function claudeProjectSettingsDirs(folder: string, homeDir: string, platform: NodeJS.Platform): ClaudeProjectSettingsDirs {
  if (platform === "win32") return { project: folder, local: folder };
  const root = claudeTrustKey(folder);
  return { project: folder, local: samePlace(root, homeDir) ? folder : root };
}

/** Claude's transcripts folder name for a project path: every character but a letter or digit as `-`. */
function claudeProjectDirName(folder: string): string {
  return folder.replace(/[^A-Za-z0-9]/g, "-");
}

/** The most of a transcript's end the failed-turn check reads: its last turn's entries, never the whole file. */
export const CLAUDE_TRANSCRIPT_TAIL_BYTES = 64 * 1024;

/**
 * Where Claude Code writes `session`'s transcript when it runs in `folder`: `<config dir>/projects/<folder's
 * name>/<session>.jsonl`. Null for an id that is not one, or a folder name past 200 characters (Claude adds a hash there).
 */
export function claudeTranscriptPath(configDir: string, folder: string, session: string): string | null {
  const name = claudeProjectDirName(folder);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(session) || !name || name.length > 200) return null;
  return join(configDir, "projects", name, `${session}.jsonl`);
}

/**
 * Claude Code's own words for a limit of the person's plan (code.claude.com/docs/en/errors.md). Its `rate_limit` alone
 * does not say so: a server slowdown has it too, and a spend limit or fast mode's has no reset to use.
 */
export const CLAUDE_PLAN_LIMIT = /^You['’]ve (?:hit|reached) your (?:(?:session|weekly|usage|opus|sonnet|haiku|fable)[\w .]* )?limit\b/i;

/**
 * How the last turn in a transcript's end ended: the error Claude Code wrote down for it, or null (it ended well,
 * a new prompt came after, or the end holds no turn). Claude Code (2.1.322) writes a turn the API refused as an
 * assistant entry with `isApiErrorMessage: true`, its words in the text, and `error` one of authentication_failed,
 * oauth_org_not_allowed, account_on_hold, verification_required, billing_error, rate_limit, overloaded,
 * invalid_request, model_not_found, server_error, unknown, max_output_tokens or cloud_credential_error; any of them,
 * and any kind it adds later, is quoted the same way. A line cut short (the read's first, or one still being
 * written) is not read.
 */
/** Only the Inbox header of this turn can identify the delivery. A tool result or quoted older prompt cannot. */
function limitPrompt(lines: string[], end: number): string | null | undefined {
  for (let i = end - 1; i >= 0; --i) {
    try {
      const entry = JSON.parse(lines[i]!);
      if (entry?.type !== "user" || entry.isSidechain || entry.isMeta) continue;
      const body = entry.message?.content;
      if (Array.isArray(body) && body.some(part => part?.type === "tool_result")) continue;
      const first = typeof body === "string" ? body : Array.isArray(body) ? body.find(part => part?.type === "text")?.text : null;
      return typeof first === "string" ? /^Plannotator Inbox: [^\n]*\((msg_[0-9A-HJKMNP-TV-Z]{26})\)\.?\s*$/.exec(first.split("\n", 1)[0]!)?.[1] ?? null : null;
    } catch { /* incomplete transcript line */ }
  }
  return undefined;
}

export function claudeTurnErrorOf(tail: string, cut = false): LaunchTurnError | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    let entry: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      entry = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const message = entry.message && typeof entry.message === "object" ? (entry.message as { content?: unknown }) : null;
    const content = message?.content;
    if (entry.type === "user") {
      // A tool's result goes on with the same turn; a prompt (the Inbox's, the person's) begins a new one.
      if (entry.isMeta === true || entry.isSidechain === true) continue;
      if (Array.isArray(content) && content.length > 0 && content.every((part) => (part as { type?: unknown })?.type === "tool_result")) continue;
      return null;
    }
    if (entry.type !== "assistant" || entry.isSidechain === true) continue;
    if (entry.isApiErrorMessage !== true) return null;
    const key = typeof entry.uuid === "string" && /^[A-Za-z0-9-]{1,64}$/.test(entry.uuid) ? entry.uuid : null;
    if (!key) return null;
    const text = Array.isArray(content)
      ? content.flatMap((part) => ((part as { type?: unknown })?.type === "text" && typeof (part as { text?: unknown }).text === "string" ? [(part as { text: string }).text] : [])).join(" ")
      : typeof content === "string"
        ? content
        : "";
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    const limit = CLAUDE_PLAN_LIMIT.test(text);
    const item = limit ? limitPrompt(lines, i) : null;
    return { key, text, at: Number.isFinite(at) ? at : Date.now(), ...(limit ? { limit: true } : {}), ...(item ? { item } : limit && cut && item === undefined ? { promptOutsideTail: true } : {}) };
  }
  return null;
}

/**
 * Whether the last turn in a transcript's end has a tool call open: an assistant `tool_use` with no `tool_result` for
 * it after it (a command, a Task's sub-agent, a Plannotator review waiting on the person). `cut`: the end read is not
 * the whole file, so a turn whose prompt is not in it may hold an older call: open, as it can't tell.
 */
export function claudeCallOpenOf(tail: string, cut: boolean): boolean {
  const answered = new Set<string>();
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry: { type?: unknown; isMeta?: unknown; isSidechain?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(lines[i]!);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object" || entry.isSidechain === true || entry.isMeta === true) continue;
    const content = entry.message && typeof entry.message === "object" ? entry.message.content : undefined;
    const parts = (Array.isArray(content) ? content : []) as { type?: unknown; id?: unknown; tool_use_id?: unknown }[];
    if (entry.type === "user") {
      // A prompt began the turn: nothing before it is open. An entry with any tool result is results, never a prompt.
      if (!parts.some((part) => part?.type === "tool_result")) return false;
      for (const part of parts) if (typeof part.tool_use_id === "string") answered.add(part.tool_use_id);
    } else if (entry.type === "assistant" && parts.some((part) => part?.type === "tool_use" && typeof part.id === "string" && !answered.has(part.id))) return true;
  }
  return cut;
}

/**
 * The end of a transcript, CLAUDE_TRANSCRIPT_TAIL_BYTES at most, read only: its last turn's error, whether a call is
 * open, and when the file was last written; null when there is no such file or it can't be read. Kept per path while
 * its size and time stay the same, so an idle session's file is read once.
 */
const transcriptTails = new Map<string, { size: number; mtime: number; turnError: LaunchTurnError | null; callOpen: boolean }>();
function claudeTranscriptTail(path: string): { mtime: number; turnError: LaunchTurnError | null; callOpen: boolean } | null {
  let fd: number | null = null;
  try {
    const stat = statAhead(path);
    if (!stat?.isFile()) return null;
    const kept = transcriptTails.get(path);
    if (kept && kept.size === stat.size && kept.mtime === stat.mtimeMs) return kept;
    const length = Math.min(stat.size, CLAUDE_TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fd = openSync(path, "r");
    const read = readSync(fd, buffer, 0, length, stat.size - length);
    // A read that starts inside a line drops that line (it is not whole); a whole file starts at its first.
    let text = buffer.subarray(0, read).toString("utf8");
    if (stat.size > length) text = text.slice(text.indexOf("\n") + 1);
    const result = { size: stat.size, mtime: stat.mtimeMs, turnError: claudeTurnErrorOf(text, stat.size > length), callOpen: claudeCallOpenOf(text, stat.size > length) };
    transcriptTails.set(path, result);
    return result;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The error the transcript's last turn ended in (`claudeTurnErrorOf` on its end); null for none or no file. */
export const claudeTranscriptTurnError = (path: string): LaunchTurnError | null => claudeTranscriptTail(path)?.turnError ?? null;

/** When the transcript was last written and, only when that was at or before `quietBefore`, whether its turn has a call open (its end is read for that); null: no such file (the run line can't tell). */
export function claudeTranscriptOutput(path: string, quietBefore = Infinity): { at: number; callOpen?: boolean } | null {
  const stat = statAhead(path);
  if (!stat) return null;
  if (stat.isFile() && stat.mtimeMs > quietBefore) return { at: stat.mtimeMs };
  const tail = claudeTranscriptTail(path);
  return tail ? { at: tail.mtime, callOpen: tail.callOpen } : null;
}

/** How long a launch folder's real path (or that it has none) is kept by `claudeFolderReals`. */
export const CLAUDE_FOLDER_REAL_KEEP_MS = 60_000;
/** The most folders `claudeFolderReals` keeps (the oldest dropped first). */
const CLAUDE_FOLDER_REALS_MAX = 256;

/**
 * A launch folder's real path, or the folder as given when it has none (gone), each kept CLAUDE_FOLDER_REAL_KEEP_MS:
 * the turn-error read looks for the transcript under both, and a folder may sit on a slow disk (a network home, an
 * automount, a sleeping drive) where each lookup holds the Inbox (#2788). A folder's real path moves only when a
 * link on its way is pointed elsewhere, and a session's transcript stays where it started.
 */
export function claudeFolderReals(options: { realpath?: (path: string) => string; now?: () => number } = {}): (folder: string) => string {
  const realpath = options.realpath ?? realpathSync;
  const now = options.now ?? Date.now;
  const kept = new Map<string, { at: number; real: string }>();
  return (folder) => {
    const at = now();
    const hit = kept.get(folder);
    if (hit && at >= hit.at && at - hit.at < CLAUDE_FOLDER_REAL_KEEP_MS) return hit.real;
    let real = folder;
    try {
      real = realpath(folder);
    } catch {
      // Gone: the path as given.
    }
    kept.delete(folder);
    kept.set(folder, { at, real });
    while (kept.size > CLAUDE_FOLDER_REALS_MAX) kept.delete(kept.keys().next().value!);
    return real;
  };
}

/**
 * Why `claude purge <folder>` may reach past that folder, or null when it may run. `plan` is the stdout of
 * `claude purge --dry-run <folder>` (null: before the dry run, the folder's own checks only).
 *
 * As run on 2.1.314 (the purge smoke), purge deletes the `projects[...]` entries of the folder and of the git
 * repository Claude maps it to. A folder below a repository's root maps to that root, and a linked worktree
 * (a `.git` FILE: `gitdir: <repo>/.git/worktrees/<name>`) maps to its main repository, so either would drop the
 * person's own project entry (its trust, allowed tools, MCP servers, history). A folder that is its own repository
 * (a `.git` folder) maps to itself. So: no `.git` above, none in the folder but a real folder, and the plan must
 * name only this folder's entry and its own transcripts folder; anything else, or a plan that can't be read, is
 * refused.
 */
export function claudePurgeRefusal(folder: string, plan: string | null): string | null {
  const repository = claudeRepositoryAbove(folder);
  if (repository) return `inside the repository ${repository}, whose own entry purge would remove`;
  try {
    if (!lstatSync(join(folder, ".git")).isDirectory()) return "its .git is not a folder (a linked worktree maps to its main repository)";
  } catch {
    // No .git: a plain folder.
  }
  if (plan === null) return null;
  const configs: string[] = [];
  const dirs: string[] = [];
  for (const line of plan.split("\n")) {
    const config = /^\s*config:\s+projects\["(.*)"\]\s*$/.exec(line);
    if (config) configs.push(config[1]!);
    const dir = /^\s*dir:\s+(\S.*?)\s*$/.exec(line);
    if (dir) dirs.push(dir[1]!);
  }
  if (configs.length === 0 && dirs.length === 0) return "its dry run listed nothing it can read";
  const other = configs.find((key) => key !== folder);
  if (other !== undefined) return `its dry run also lists projects["${other}"]`;
  const otherDir = dirs.find((dir) => /\/projects\/[^/]+\/?$/.test(dir) && basename(dir) !== claudeProjectDirName(folder));
  if (otherDir !== undefined) return `its dry run also lists ${otherDir}`;
  return null;
}

/** What Open in Terminal runs when no session exists yet (an untrusted folder): plain `claude`, so its trust prompt shows. */
export function claudeTrustCommand(folder: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellInFolder(folder, "claude");
  return `cd ${shellQuote(folder)} && claude`;
}

/**
 * `environment`: the plain env every call but the start runs with (status,
 * stop, respawn, rm). The start brings its own: the person's login shell,
 * read for that launch only.
 */
export function createClaudeHost(options: {
  environment: () => Promise<AgentEnvironment>;
  /** Where the person's own Claude files are (their HOME and CLAUDE_CONFIG_DIR): the trust read. */
  files: () => AgentEnvironment;
  /** Where a host read that could not be used is told (default: stderr): never silently "no host". */
  log?: (line: string) => void;
}) {
  const log = options.log ?? ((line: string) => console.error(line));
  const run = async (argv: string[], cwd: string | undefined, timeoutMs = COMMAND_TIMEOUT_MS, environment?: AgentEnvironment, more: { outputCap?: number; env?: Readonly<Record<string, string>> } = {}) => {
    const e = environment ?? (await options.environment());
    // A start's own env may not reach `claude` (its shell read failed): the plain env also searches Claude's install folders.
    const claude = e.which("claude") ?? (environment ? (await options.environment()).which("claude") : null);
    if (!claude) return { result: { exitCode: 127, timedOut: false, stdout: "", stderr: "claude is not on PATH" } as AgentRunResult, missing: true };
    return { result: await e.run([claude, ...argv], { timeoutMs, killGroup: false, ...(cwd ? { cwd } : {}), ...more }), missing: false };
  };

  /**
   * Every session Claude's supervisor knows (`--all`), or null when it could not be read (logged, with what came back).
   * `--all` stays: a stopped or finished session must read as such, not as removed ("absent"). Its output grows with
   * every session not removed, so it keeps far more than other calls (`CLAUDE_AGENTS_OUTPUT_CAP`).
   */
  const agents = async (cwd?: string): Promise<ClaudeAgent[] | null> => {
    const { result, missing } = await run(["agents", "--json", "--all", ...(cwd ? ["--cwd", cwd] : [])], cwd, COMMAND_TIMEOUT_MS, undefined, { outputCap: CLAUDE_AGENTS_OUTPUT_CAP, env: CLAUDE_LIST_ENV });
    const where = cwd ? ` --cwd ${cwd}` : "";
    const bytes = Buffer.byteLength(result.stdout, "utf8");
    if (result.exitCode !== 0) {
      if (!missing) log(`claude agents --json --all${where}: exit ${result.exitCode}${result.timedOut ? " (timed out)" : ""}, ${bytes} bytes of stdout; no host read (${result.stderr.trim().split("\n")[0] ?? ""})`);
      return null;
    }
    const parsed = parseAgentsJson(result.stdout);
    if (!parsed) {
      const cut = result.stdout.length >= CLAUDE_AGENTS_OUTPUT_CAP ? `, cut at the ${CLAUDE_AGENTS_OUTPUT_CAP}-character cap` : "";
      log(`claude agents --json --all${where}: ${bytes} bytes of stdout that are not a JSON list${cut}; no host read`);
    }
    return parsed;
  };

  return {
    agents,
    /**
     * `claude --bg` in `folder` with the launch's settings file, then the full
     * session id. `allowBypass` (the person recorded bypass consent) adds
     * `--allow-dangerously-skip-permissions`, so the session may switch to
     * bypass later (the card's Full permissions); `mode` adds `--permission-mode`
     * (null: the person's own default mode). Nothing else goes on argv. Auto
     * mode refused (a CLI without it): started again with no mode (an auto
     * launch's settings file pins default mode), and `modeRefused` says why.
     * A failure names the folder as `shownFolder` (`~/…`).
     */
    async start(input: {
      folder: string;
      shownFolder: string;
      name: string;
      settingsPath: string;
      mode: ClaudeLaunchMode;
      choice?: readonly string[];
      allowBypass: boolean;
      environment: AgentEnvironment;
    }): Promise<({ ok: true; session: string; short: string } | ({ ok: false; missing: boolean } & ClaudeStartFailure)) & { output: string; modeRefused?: string }> {
      // A name that starts with "-" would read as a flag.
      // Windows: a `claude.cmd` starts through cmd.exe, which can't carry `"`, `%`, `!`, `^` or a line break.
      const plain = process.platform === "win32" ? input.name.replace(/["%!^\u0000-\u001f\u007f]/g, "") : input.name;
      const name = plain.replace(/^-+/, "").trim() || "Inbox";
      const base = ["--bg", "--name", name, "--settings", input.settingsPath, ...(input.choice ?? []), ...(input.allowBypass ? ["--allow-dangerously-skip-permissions"] : [])];
      let { result, missing } = await run([...base, ...(input.mode ? ["--permission-mode", input.mode] : [])], input.folder, START_TIMEOUT_MS, input.environment);
      let output = `${result.stdout}${result.stderr ? `\n[stderr]\n${result.stderr}` : ""}`;
      let modeRefused: string | undefined;
      if (input.mode === "auto" && !missing && refusedForMode(result)) {
        modeRefused = startFailureOf(result, input.shownFolder).text;
        ({ result, missing } = await run(base, input.folder, START_TIMEOUT_MS, input.environment));
        output = `${output}\n[auto mode refused; started again with no --permission-mode]\n${result.stdout}${result.stderr ? `\n[stderr]\n${result.stderr}` : ""}`;
      }
      const more = modeRefused ? { modeRefused } : {};
      const started = result.exitCode === 0 ? parseBackgrounded(result.stdout) : null;
      if (!started) return { ok: false, missing, ...startFailureOf(result, input.shownFolder), output, ...more };
      // The supervisor lists the session as soon as `--bg` returns; a short retry covers a busy one.
      for (let attempt = 0; attempt < 5; attempt++) {
        const found = agentByShort((await agents(input.folder)) ?? [], started.short);
        if (found) return { ok: true, session: found.sessionId, short: started.short, output, ...more };
        await Bun.sleep(400);
      }
      // Never leave it running unseen (Try again would start a second one): stop and remove it first.
      const stop = (await run(["stop", started.short], undefined)).result;
      const rm = (await run(["rm", started.short], undefined)).result;
      return {
        ok: false,
        missing: false,
        code: "failed",
        text: `Claude Code started ${started.short} but did not list it.`,
        output: `${output}\n[not listed: stop ${started.short} exit ${stop.exitCode}, rm exit ${rm.exitCode}]`,
      };
    },
    help: async () => (await run(["--help"], undefined, LAUNCH_CHOICES_RUN_MS)).result,
    stop: async (short: string) => (await run(["stop", short], undefined)).result,
    respawn: async (short: string, environment: AgentEnvironment) => (await run(["respawn", short], undefined, COMMAND_TIMEOUT_MS, environment)).result,
    rm: async (short: string) => (await run(["rm", short], undefined)).result,
    /**
     * `claude purge --yes <folder>`: every session, transcript and `~/.claude.json` entry Claude keeps for that folder
     * (`--yes`: no confirmation, which would wait on a terminal no one sees). Only ever a scratch folder, and only
     * when it reaches nothing else (`claudePurgeRefusal`): `--dry-run` first, and the plan must name that folder alone.
     */
    purge: async (folder: string): Promise<AgentRunResult & { skipped?: string }> => {
      const skip = (why: string, result?: AgentRunResult) => ({ ...(result ?? { exitCode: 0, timedOut: false, stdout: "", stderr: "" }), skipped: why });
      const before = claudePurgeRefusal(folder, null);
      if (before) return skip(before);
      const dry = (await run(["purge", "--dry-run", folder], undefined)).result;
      // Exit 1 with nothing found ("No Claude Code project state found"): nothing to purge.
      if (dry.exitCode !== 0) return skip(`the dry run exited ${dry.exitCode}`, dry);
      const planned = claudePurgeRefusal(folder, dry.stdout);
      if (planned) return skip(planned, dry);
      return (await run(["purge", "--yes", folder], undefined)).result;
    },
    /** Whether Claude Code trusts `folder` already (read only). */
    trusts: (folder: string): boolean => claudeTrustsFolder(options.files(), folder),
    /** Where a launch's trust is accepted: its untrusted failure names it, and Open in Terminal runs `claude` there. */
    trustFolder: (launch: { folder: string; scratch: boolean }) => claudeTrustFolder(launch.folder, launch.scratch),
  };
}

export type ClaudeHost = ReturnType<typeof createClaudeHost>;

// ── The launch host ──

const CLAUDE = "claude-code" as const;
/** The agent's own Inbox call never prompts, whatever the person's permission mode. */
const INBOX_TOOL_PERMISSION = `mcp__plannotator__${INBOX_TOOL_NAME}`;
/**
 * A Super Thread reader's and watch's commands, allowed on top of whatever the person's own settings allow: the two
 * verdicts and the connected apps' tools, through the Inbox (inbox-super-watch-tools.ts).
 */
export const CLAUDE_VERDICT_ALLOW: readonly string[] = ["Bash(plannotator inbox bring:*)", "Bash(plannotator inbox quiet:*)", "Bash(plannotator inbox composio:*)"];
/**
 * A scheduled watch's check: its verdicts and app tools, and reading and editing its own notes folder, which sits
 * outside the folder the check runs in (as the Inbox assistant's notes do).
 */
export const claudeWatchAllow = (notesFolder: string, platform: NodeJS.Platform = process.platform): string[] => {
  const read = claudeReadRule(notesFolder, platform);
  return [...CLAUDE_VERDICT_ALLOW, read, read.replace(/^Read\(/, "Edit(")];
};
/**
 * The Inbox assistant's own runs only (inbox-assistant-router.ts, `superReader: "assistant"`), never a Super Thread
 * reader: its decision command, the two read-only lookups its words name in their shell form, and reading and editing
 * its notes, which sit outside the scratch folder it runs in.
 */
export const claudeAssistantAllow = (dataDir: string, platform: NodeJS.Platform = process.platform): string[] => {
  const read = claudeReadRule(join(launchUploadsDir(dataDir), "..", "router-workspace"), platform);
  return ["Bash(plannotator inbox assistant:*)", "Bash(plannotator inbox call read_thread:*)", "Bash(plannotator inbox call search:*)", read, read.replace(/^Read\(/, "Edit(")];
};
/**
 * Read of everything under a folder, whatever folder the session runs in: `//` makes a rule's path absolute (a single
 * `/` means the project's root). Windows: Claude matches rules in POSIX form, the drive first (`//c/Users/me/**`).
 */
export const claudeReadRule = (folder: string, platform: NodeJS.Platform = process.platform) =>
  `Read(/${platform === "win32" ? claudeRulePathOf(folder) : folder}/**)`;

const resultOf = (result: AgentRunResult): LaunchHostResult => ({ exitCode: result.exitCode, text: `${result.stdout}${result.stderr}` });

/**
 * Claude Code as a `LaunchHost`. Beyond the interface it keeps `settingsState`, Settings → Agents' Claude
 * words (the full-permissions switch), until another agent needs a Settings row of its own.
 */
export function createClaudeLaunchHost(ctx: LaunchHostContext) {
  /** Where the person's own Claude files are: their HOME and `CLAUDE_FILES_ENV` (the last shell read's, else the Inbox's). */
  const claudeFiles = () => {
    const env: Record<string, string> = {};
    for (const name of CLAUDE_FILES_ENV) {
      const value = ctx.shell()?.[name] ?? ctx.ownEnv()[name];
      if (value) env[name] = value;
    }
    return createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env });
  };
  const cli = createClaudeHost({ environment: ctx.environment, files: claudeFiles, log: ctx.log });
  /** The sessions whose transcript this Inbox saw (`sawConversation`). */
  const seenHere = new Set<string>();
  /** The launch's transcript was in this Claude config folder and is in none of its project folders now. In doubt: false. */
  const conversationGone = async (launch: InboxLaunchRecord): Promise<boolean> => {
    const { session, session_ref: short } = launch;
    // A session of the person's own that a launch took over is theirs to look for.
    if (!session || !short || launch.adopted_session) return false;
    const configDir = claudeConfigDir(claudeFiles());
    const store = join(configDir, "projects");
    if (!sameConversationStore(ctx.launchDir(launch.id), session, store) || mayHold(store, (name) => name.startsWith(`${session}.`), 1)) return false;
    // After a `/clear` in it the job goes on under another session id. Its list says so only while it runs; stopped, only
    // its own file does (2.1.358).
    const goesOnWith = () => {
      try {
        return (JSON.parse(readFileSync(join(configDir, "jobs", short, "state.json"), "utf8")) as { resumeSessionId?: unknown }).resumeSessionId;
      } catch {
        return null;
      }
    };
    const job = agentByShort((await cli.agents()) ?? [], short);
    return !!job && job.id === short && job.sessionId === session && job.pid === null && goesOnWith() === session;
  };
  /** Launch folders' real paths, for the turn-error read (`claudeFolderReals`). */
  const folderReal = claudeFolderReals();
  /**
   * A start or a restart runs with the person's login env: either may be the call that starts Claude's shared
   * supervisor, and a session gets the supervisor's env, not its caller's. Only the settings file reaches a
   * session whose supervisor was already running.
   */
  const loginEnvironment = (login: LaunchEnv) => createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env: launchSpawnEnv(login) });
  /** The person's own Claude setup (bypass consent, a bypass disable, their default mode), read from their files now; `folder` adds that project's settings. */
  const claudeSetup = (folder: string | null = null) => claudeBypassSetup(claudeFiles(), folder);
  /** How a launch made now would start (`launchStartOf`), from the switch, the person's Claude setup and the last shell read. */
  const startNow = (setup: ReturnType<typeof claudeSetup>) =>
    launchStartOf({ setting: ctx.config().fullPermissions, defaultMode: setup.defaultMode, shellSkips: shellSkipsPermissions(ctx.shell()), consent: setup.consent, disabled: setup.disabled });
  /** The folder a start failure names and Open in Terminal trusts: a scratch launch's root, unless it became a repository. */
  const trustFolderOf = cli.trustFolder;
  /** A launch's `--permission-mode`: bypass for full permissions, none for the person's own default mode, else auto. */
  const modeOf = (launch: InboxLaunchRecord): ClaudeLaunchMode => (inboxLaunchFullPermissions(launch) ? "bypassPermissions" : launch.own_mode ? null : "auto");

  /**
   * The launch's settings file. Every launch, full included, has the permission hook: whatever Claude still
   * asks (bypass mode's safety checks; every prompt when Claude declined bypass) comes to a card, never to a
   * Terminal dialog no one sees. An auto launch pins `defaultMode: "default"`: when Claude drops auto mode
   * (its killswitch, a CLI without it) the session lands in default mode, never in the person's own bypass.
   * `enableAllProjectMcpServers`: Claude's "New MCP server found" prompt would wait in the hidden session, with the
   * folder's hooks held behind it. A server in the person's `disabledMcpjsonServers` still stays off (2.1.316: that
   * list is checked first), and it is here, not `enabledMcpjsonServers`, which Claude moves into the project's files.
   */
  const writeSettings = (launch: InboxLaunchRecord, login: LaunchEnv, person: Record<string, unknown> | null, superReader: LaunchSuperReader | false = false): string => {
    const fullPermissions = inboxLaunchFullPermissions(launch);
    const dir = ctx.launchDir(launch.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "settings.json");
    const isDefaultDataDir = resolve(ctx.dataDir) === resolve(getDefaultPlannotatorDataDir(ctx.homeDir));
    // Hand-set only, never by the window: the real-CLI smoke pins haiku with it.
    const model = ctx.config().model;
    const ours = {
      ...(model ? { model } : {}),
      env: { ...launchSettingsEnv(login, {
        launchId: launch.id,
        key: randomBytes(32).toString("hex"),
        dataDir: isDefaultDataDir ? null : ctx.dataDir,
        fullPermissions,
        bypassAvailable: launch.bypass_available === true,
      }), [LAUNCH_DATA_DIR_ENV]: resolve(ctx.dataDir) },
      enableAllProjectMcpServers: true,
      // A Super Thread reader is an ordinary launch whose two verdict commands are also allowed, so its answer never waits on a prompt.
      permissions: { allow: [INBOX_TOOL_PERMISSION, claudeReadRule(launchUploadsDir(ctx.dataDir)), ...(superReader === "assistant" ? claudeAssistantAllow(ctx.dataDir) : typeof superReader === "object" ? claudeWatchAllow(superReader.watch) : superReader ? CLAUDE_VERDICT_ALLOW : [])], ...(modeOf(launch) === "auto" ? { defaultMode: "default" } : {}), ...(launch.also_folders?.length ? { additionalDirectories: launch.also_folders } : {}) },
      // Permission prompts come to the launch thread as questions (inbox-launch-claude-permission.ts).
      hooks: { ...launchPermissionHooks(ctx.selfCommand), ...launchWaitingHooks(ctx.selfCommand) },
    };
    // The person's file may hold a secret: it is only ever copied here, 0600.
    const settings = person ? mergeClaudeLaunchSettings(person, ours) : ours;
    writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    recordSkipRmPrompts(launch, login);
    return path;
  };

  /**
   * A restart reads the settings file its start wrote (Claude Code 2.1.346 reads it again), so only its folders are
   * brought up to date: the person's own, and the coordinator's ticked projects as they are now. A launch that never
   * had any is left as it is. The person's file unreadable now: nothing the session had is taken away.
   */
  const refreshAlsoFolders = (launch: InboxLaunchRecord): void => {
    if (!launch.also_folders) return;
    const path = join(ctx.launchDir(launch.id), "settings.json");
    try {
      const settings = JSON.parse(readFileSync(path, "utf8")) as { permissions?: Record<string, unknown> };
      const foldersOf = (from: unknown) => {
        const list = (from as { permissions?: { additionalDirectories?: unknown } } | null | undefined)?.permissions?.additionalDirectories;
        return Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : [];
      };
      const person = personSettings();
      const additionalDirectories = [...new Set([...foldersOf(person && !person.ok ? settings : person?.settings), ...launch.also_folders])];
      writeFileSync(path, `${JSON.stringify({ ...settings, permissions: { ...settings.permissions, additionalDirectories } }, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      ctx.log(`Inbox launch ${launch.id}: its folders were not brought up to date: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const nameDataDir = (launch: InboxLaunchRecord): void => {
    const path = join(ctx.launchDir(launch.id), "settings.json");
    try {
      const settings = JSON.parse(readFileSync(path, "utf8")) as { env?: Record<string, string> };
      if (!settings.env?.PLANNOTATOR_LAUNCH || settings.env[LAUNCH_DATA_DIR_ENV] === resolve(ctx.dataDir)) return;
      writeFileSync(path, `${JSON.stringify({ ...settings, env: { ...settings.env, [LAUNCH_DATA_DIR_ENV]: resolve(ctx.dataDir) } }, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      ctx.log(`Inbox launch ${launch.id}: its data dir was not named: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * The person's skip-rm-prompts switch as their login shell has it at this start or restart, on the Inbox's record of
   * the launch (`skip_rm_prompts`), before the session runs. Never in the settings file: the session can write that.
   */
  const recordSkipRmPrompts = (launch: InboxLaunchRecord, login: LaunchEnv): void => ctx.skipRmPrompts?.(launch.id, shellSkipsPermissions(login));

  let version: string | null = null;
  const choiceLists = launchChoiceCache(async () => {
    // Help with no `--effort` (an older CLI) means no menu, not the fallback lists.
    const help = await cli.help();
    return help.exitCode === 0 && !help.timedOut && /--effort <level>/.test(help.stdout) ? parseClaudeChoices(help.stdout) : null;
  });

  // `claude auth status`: kept CLAUDE_AUTH_TTL_MS (signed out, CLAUDE_AUTH_SIGNED_OUT_TTL_MS), and one check at a time,
  // shared, since a Send and every compose read ask availability.
  let auth: { key: string; at: number; state: ReturnType<typeof claudeAuthState> } | null = null;
  let checking: { key: string; answer: Promise<ReturnType<typeof claudeAuthState>> } | null = null;
  const authState = (files: AgentEnvironment, path: string, configDir: string | null): Promise<ReturnType<typeof claudeAuthState>> => {
    const key = JSON.stringify([path, configDir]);
    const kept = auth && auth.key === key ? auth : null;
    if (kept && Date.now() - kept.at < (kept.state === "signed_out" ? CLAUDE_AUTH_SIGNED_OUT_TTL_MS : CLAUDE_AUTH_TTL_MS)) return Promise.resolve(kept.state);
    if (checking?.key === key) return checking.answer;
    const answer = files
      .run([path, "auth", "status"], { timeoutMs: 10_000 })
      .then(claudeAuthState, () => "unknown" as const)
      .then((state) => {
        auth = { key, at: Date.now(), state };
        return state;
      })
      .finally(() => {
        if (checking?.answer === answer) checking = null;
      });
    checking = { key, answer };
    return answer;
  };
  const personSettings = (): ClaudeSettingsFileRead | null => {
    const typed = ctx.config().settingsFile;
    if (!typed) return null;
    const path = claudeSettingsFilePath(typed, ctx.homeDir);
    return readClaudeSettingsFile(path, ctx.displayFolder(path));
  };
  /** The launched session may sign in another way the check can't see (the login shell's token, a cloud provider, a gateway). */
  const signsInOtherwise = (e: AgentEnvironment) => {
    const shell = ctx.shell();
    if (CLAUDE_OTHER_SIGN_IN_ENV.some((name) => !!shell?.[name] || !!e.env[name])) return true;
    const person = personSettings();
    return !!person?.ok && claudeSettingsSignIn(person.settings);
  };

  return {
    agent: CLAUDE,
    name: CLAUDE_NAME,
    // Of a login-shell read: where the person's Claude files are, and the skip-permissions export.
    shellNames: [...CLAUDE_FILES_ENV, CLAUDE_SKIP_PERMISSIONS_ENV],
    // Whether the login shell signs Claude Code in some other way: set or not, never the value.
    shellFlags: CLAUDE_OTHER_SIGN_IN_ENV,

    /**
     * `claude` on the plain env's PATH (the Inbox's, the last login PATH, Claude's install folders), new enough, the
     * plugin's mod and its Inbox tool on, and new enough for that mod (below it: `too_old` with `held`, so New message
     * holds Start and says why; the mod's floor is the lower one, so such a Claude Code is below launch's too). With `folders`, the plugin is on for at least one of them, with that
     * folder's project settings (a project can turn it on, or off, for itself).
     */
    async available(folders: readonly string[] = []): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = e.which("claude");
      if (!path) return { ok: false, missing: true, reason: "claude is not on the Inbox's PATH or in ~/.local/bin or ~/.claude/local", code: "missing" };
      const ran = await agentVersionRun(e, path, { timeoutMs: 10_000 });
      const found = parseClaudeVersion(ran.stdout);
      version = found ? `${path}@${found}` : null;
      // Too old for the plugin's mod (CLAUDE_CODE_MOD_MIN_VERSION), read from this same answer as Settings → Agents
      // reads it: a session started now would never poll, so it never gets its first turn. Held, with the plugin, the
      // mod and its Inbox tool on (below). Anything unknown (a timeout, a failure, another program's line) is not.
      const modLine = ran.timedOut || ran.exitCode !== 0 ? "" : (ran.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "");
      const modTooOld = claudeCodeTooOldForMod(modLine) ? /^(\d+\.\d+\.\d+)/.exec(modLine)![1]! : null;
      const below = !found || !versionAtLeast(found, CLAUDE_LAUNCH_MIN_VERSION);
      const tooOld: LaunchAvailability = { ok: false, missing: false, reason: `Claude Code ${found ?? "?"} is older than ${CLAUDE_LAUNCH_MIN_VERSION}`, code: "too_old" };
      if (!found || (below && !modTooOld)) return tooOld;
      // In the Claude folder a launched session will use: CLAUDE_CONFIG_DIR may be set only in the person's shell.
      const configDir = ctx.shell()?.CLAUDE_CONFIG_DIR;
      const files = configDir ? createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env: { ...e.env, CLAUDE_CONFIG_DIR: configDir } }) : e;
      const pluginOn =
        folders.length === 0
          ? claudeCodePluginEnabled(files)
          : folders.some((folder) => claudeCodePluginEnabled(files, claudeProjectSettingsDirs(folder, ctx.homeDir, ctx.platform)));
      if (!pluginOn) return below ? tooOld : { ok: false, missing: false, reason: "Plannotator's Claude Code plugin or its Inbox tool is off", code: "plugin_off" };
      if (!claudeCodeInboxToolOn(files)) return below ? tooOld : { ok: false, missing: false, reason: "Plannotator's Claude Code plugin or its Inbox tool is off", code: "tool_off" };
      if (modTooOld) return { ok: false, missing: false, reason: `Claude Code ${modTooOld} is older than ${CLAUDE_HELD_NEEDS}`, code: "too_old", held: { version: modTooOld, needs: CLAUDE_HELD_NEEDS } };
      // Signed in, as a launched session will be (its Claude folder). Over SSH macOS keeps the login locked, so this
      // reads as signed out; the launch block says the Inbox was started over SSH.
      if ((await authState(files, path, configDir ?? null)) === "signed_out" && !signsInOtherwise(files)) return { ok: false, missing: false, reason: "Claude Code isn't signed in", code: "signed_out" };
      return { ok: true, version: found };
    },

    choices: () => choiceLists(version),

    /** The switch, the person's own Claude setup (with this folder's settings) and the last finished shell read. */
    startOf: (folder: string) => startNow(claudeSetup(folder)),

    /** Claude Code trusts the folder (or one above it), so every scratch folder in it starts without a trust prompt. */
    trusts: cli.trusts,
    keepsTrust: true,

    /**
     * Compose's Trust and start and the run line's Trust folder. Home: Claude never saves trust there. The
     * file-system root, or a folder above home: that trust would cover home too.
     */
    trustOffer(target: LaunchTrustTarget): LaunchTrustOffer | null {
      const folder = trustFolderOf(target);
      const key = claudeTrustKey(folder);
      const home = placeKey(ctx.homeDir).normalize("NFC");
      if (key === home || home.startsWith(`${key}${sep}`) || dirname(key) === key) return null;
      return {
        folder: key,
        // Where Claude starts, its repository's root, the folder trusted and the key: Claude reads a worktree's local
        // settings from its main checkout, and a `.git` file can name a folder other than the one shown.
        read: () =>
          claudeTrustReading(
            [target.folder, claudeRepositoryAbove(target.folder), folder, key].filter((f) => f !== null),
            key === placeKey(folder).normalize("NFC") ? null : { shown: ctx.displayFolder(key), folder: basename(folder) },
          ),
        accept: async (allowed) => {
          const config = claudeGlobalConfigPath(claudeFiles());
          try {
            await acceptClaudeTrust(config, key, undefined, allowed);
          } catch (error) {
            throw new Error(`Could not update ${ctx.displayFolder(config)}: ${(error as Error).message}. Nothing was changed.`);
          }
        },
      };
    },

    /** The folders the how-to tells to start elsewhere. Home with no repository, and a folder above home, are not among them. */
    trustCoversHome(target: LaunchTrustTarget): boolean {
      const place = placeKey(target.folder);
      if (dirname(place) === place) return true;
      const home = placeKey(ctx.homeDir).normalize("NFC");
      return hasGit(home) && claudeTrustKey(trustFolderOf(target)) === home;
    },

    /**
     * The settings file, then `claude --bg`. How it starts comes from the launch record (fixed when it was
     * made), never the live switch or shell: a Try again after either changed starts the session the card
     * describes. Full permissions: bypass mode; the person's own default mode: no flag; otherwise auto mode.
     */
    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; superReader?: LaunchSuperReader }) {
      const person = personSettings();
      if (person && !person.ok) {
        ctx.startLog(launch.id, person.text);
        return { ok: false as const, code: "failed" as const, text: person.text };
      }
      const settingsPath = writeSettings(launch, input.login, person?.settings ?? null, input.superReader ?? false);
      const result = await cli.start({
        folder: launch.folder,
        shownFolder: ctx.displayFolder(trustFolderOf(launch)),
        name: input.name,
        settingsPath,
        mode: modeOf(launch),
        choice: launchChoiceArgs(CLAUDE, { model: launch.model, effort: launch.effort }),
        allowBypass: launch.bypass_available === true,
        environment: loginEnvironment(input.login),
      });
      ctx.startLog(launch.id, result.output);
      if (result.modeRefused) {
        ctx.startLog(launch.id, `auto mode refused, started in default mode: ${result.modeRefused}`);
        ctx.log(`Inbox launch ${launch.id}: auto mode refused (${result.modeRefused}); started in default mode`);
      }
      return result.ok ? { ok: true as const, session: result.session, ref: result.short } : { ok: false as const, code: result.missing ? ("missing" as const) : result.code, text: result.text };
    },

    reportsPlace: true,

    /**
     * Start in Rex: interactive `claude` in the folder, as the session id the Inbox picks now (`--session-id`), or
     * the same session again (`--resume`), with the same settings file and flags as `--bg` (so its permission
     * prompts come to the Inbox's card as well as its own dialog in the tab). The plugin connects it at its start,
     * as that id, and takes the root as its first turn: the message is never on the command line.
     */
    async rexCommand(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; resume: boolean; fresh?: boolean; superReader?: LaunchSuperReader }) {
      const person = personSettings();
      if (person && !person.ok) {
        ctx.startLog(launch.id, person.text);
        return { ok: false as const, code: "failed" as const, text: person.text };
      }
      const settingsPath = writeSettings(launch, input.login, person?.settings ?? null, input.superReader ?? false);
      const session = input.resume && launch.session ? launch.session : randomUUID();
      // The same session again: resumed, unless it never took a turn (`fresh`: no conversation to resume yet).
      const resume = input.resume && !input.fresh;
      const mode = modeOf(launch);
      const args = [
        resume ? "--resume" : "--session-id",
        session,
        // Named for its thread, as a background start is (`--bg --name`); a session started again keeps the name it has.
        ...(resume ? [] : ["--name", input.name.replace(/^-+/, "").trim() || "Inbox"]),
        "--settings",
        settingsPath,
        ...launchChoiceArgs(CLAUDE, { model: launch.model, effort: launch.effort }),
        ...(launch.bypass_available === true ? ["--allow-dangerously-skip-permissions"] : []),
        ...(mode ? ["--permission-mode", mode] : []),
      ];
      const command = ctx.platform === "win32" ? powerShellInFolder(launch.folder, `claude ${args.map((arg) => powerShellQuote(arg.replace(/"/g, "'"))).join(" ")}`) : `cd ${shellQuote(launch.folder)} && exec claude ${args.map(shellQuote).join(" ")}`;
      ctx.startLog(launch.id, `rex: ${command}`);
      return { ok: true as const, session, ref: session, command };
    },

    /** `claude agents --json --all`: a session by its short id, or the one whose full id it prefixes. */
    async sessions() {
      const agents = await cli.agents();
      if (!agents) return null;
      // Asked for every launch each second: each ref is looked for once in this read.
      const found = new Map<string, ReturnType<LaunchSessions>>();
      return (ref: string) => {
        let state = found.get(ref);
        if (!state) {
          const agent = agents.find((a) => a.id === ref || a.sessionId.startsWith(ref));
          found.set(ref, (state = agent ? { status: agent.status, state: agent.state, waitingFor: agent.waitingFor } : "absent"));
        }
        return state;
      };
    },

    /** Read anew each time: `claude attach <id>` starts an ended session again, so an old answer is no proof. */
    async runsNow(ref: string, session: string) {
      const agents = await cli.agents();
      return !!agents && claudeRunsNow(agents, ref, session);
    },

    /** The mod's bridge poll. */
    live: (session: string) => ctx.bridge.runStateOf(session),

    /**
     * When its transcript was last written (Claude Code appends every message and tool call of a turn to it), and
     * whether a call of its turn is open (a Task's sub-agent writes its own file, so its open Task call stands for it).
     * Null: no transcript found, so it can't tell.
     */
    output(launch: InboxLaunchRecord, session: string, quietBefore: number) {
      const configDir = claudeConfigDir(claudeFiles());
      for (const folder of new Set([launch.folder, folderReal(launch.folder)])) {
        const path = claudeTranscriptPath(configDir, folder, session);
        const found = path ? claudeTranscriptOutput(path, quietBefore) : null;
        if (found) return found;
      }
      return null;
    },

    /**
     * The error the launched session's last turn ended in, from the end of its own transcript (read only; Claude
     * tells the Inbox nothing of it). The folder it started in, as given and as its real path (Claude may write either).
     */
    turnError(launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      const configDir = claudeConfigDir(claudeFiles());
      const seen = (path: string) => {
        if (!seenHere.has(session)) sawConversation(ctx.launchDir(launch.id), session, join(configDir, "projects"));
        seenHere.add(session);
        return claudeTranscriptTurnError(path);
      };
      const real = folderReal(launch.folder);
      for (const folder of new Set([launch.folder, real])) {
        const path = claudeTranscriptPath(configDir, folder, session);
        if (path && statAhead(path)) return seen(path);
      }
      return null;
    },

    /** `claude respawn <short>`: a pending reply is delivered once it connects. Claude checks trust here too. */
    async resume(launch: InboxLaunchRecord): Promise<LaunchHostResult & { failure: { code: "untrusted" | "failed" | "gone"; text: string } | null }> {
      if (await conversationGone(launch)) {
        // Never `respawn`: it says nothing of the loss and begins an empty conversation under the same id (2.1.358).
        return { exitCode: 1, text: `no transcript of ${launch.session} is left`, failure: { code: "gone", text: "Its conversation is no longer on this computer." } };
      }
      refreshAlsoFolders(launch);
      nameDataDir(launch);
      const login = await ctx.loginEnv();
      recordSkipRmPrompts(launch, login);
      const result = await cli.respawn(launch.session_ref!, loginEnvironment(login));
      return { ...resultOf(result), failure: result.exitCode === 0 ? null : startFailureOf(result, ctx.displayFolder(trustFolderOf(launch))) };
    },
    stop: async (ref: string) => resultOf(await cli.stop(ref)),
    remove: async (ref: string) => resultOf(await cli.rm(ref)),
    /** Not in a folder inside a repository: there `claude purge` would drop the repository's own entry too. */
    purge: async (folder: string) => {
      const result = await cli.purge(folder);
      return { ...resultOf(result), ...(result.skipped ? { skipped: result.skipped } : {}) };
    },

    attach: (launch: InboxLaunchRecord) => (launch.session_ref ? claudeAttachCommand(launch.folder, launch.session_ref) : null),
    /** A start or restart Claude refused for trust: plain `claude` where trust is keyed, so its trust prompt shows. */
    terminal: (launch: InboxLaunchRecord, untrusted: boolean) =>
      launch.session_ref && !untrusted ? claudeAttachCommand(launch.folder, launch.session_ref) : claudeTrustCommand(trustFolderOf(launch)),

    permissions: createLaunchPermissions,

    /**
     * Settings → Agents' switch: the person's choice once set; never set, what their own setup says
     * (`follows`: on because their Claude settings or their shell run Claude in bypass mode). `own_mode`: a
     * launch starts in their own default mode; `bypass_off`: they want full permissions, and Claude Code's
     * settings turn bypass mode off (`disableBypassPermissionsMode`); `needs_consent`: they want them, and Claude Code's
     * bypass notice is not accepted on this computer, so a launch starts without them. It uses the last shell read.
     */
    settingsState() {
      const setting = ctx.config().fullPermissions;
      const setup = claudeSetup();
      const start = startNow(setup);
      const follows = setting === null && start.wantsFull ? (setup.defaultMode === "bypassPermissions" ? "claude" : "shell") : null;
      const { settingsFile } = ctx.config();
      return {
        settings_file: settingsFile,
        ...(settingsFile ? { settings_file_shown: ctx.displayFolder(claudeSettingsFilePath(settingsFile, ctx.homeDir)) } : {}),
        full_permissions: setting ?? start.wantsFull,
        follows,
        own_mode: start.ownMode,
        bypass_off: start.wantsFull && setup.disabled,
        needs_consent: start.wantsFull && !setup.disabled && !setup.consent,
      };
    },
  } satisfies LaunchHost & { settingsState(): unknown };
}
