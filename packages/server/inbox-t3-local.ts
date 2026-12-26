/**
 * T3 Code on this machine: a reply goes into a T3 thread as a new turn
 * through T3's own `t3` command, with no sign-in. Both T3 wakes send this way
 * first: a Claude thread's (inbox-t3-wake.ts, the thread id is T3's) and a
 * Codex thread's (inbox-codex-wake.ts, found through T3's state).
 *
 * T3 runs Codex as its own `codex app-server` and starts every turn itself. A
 * turn Codex starts on its own (a `codex queue` item) is one T3 never shows:
 * its adapter parks it as an unknown subagent's turn and drops its events (T3
 * v0.1.9, CodexAdapterV2.ts `rememberSubagentTurnStarted`), so the agent
 * answers from a turn the person cannot see. So the Codex wake never queues
 * for such a thread (its rollout's originator says T3), and sends here:
 *
 *  - T3's home is `$T3CODE_HOME`, else `~/.t3`, as T3 resolves it (a
 *    server started with `--base-dir` elsewhere is not found: its replies
 *    wait as for a closed T3). Its command is the launcher T3's desktop app
 *    writes there (`bin/t3`), else a `t3` on PATH, run for that home;
 *  - T3 runs when `<home>/userdata/server-runtime.json` names a live process:
 *    the file `t3 thread` reads to find the server, so a T3 another user runs
 *    reads as closed. Reading it costs nothing, so a reply that waits on a
 *    closed T3 looks every few seconds (`onceRunning`);
 *  - the Codex thread's T3 thread is found in T3's own state, read only
 *    (`<home>/userdata/statev2.sqlite`, the provider thread whose native id
 *    is the Codex thread's): neither Codex nor `t3 thread show --json` names
 *    it. A database of another shape is not read (none is found);
 *  - the text goes on stdin (`t3 thread send <thread> - --json`), so no
 *    shell ever reads it, and the command gets only HOME, the user, PATH, the
 *    temp folder, the locale and T3's home: never this process's identity
 *    variables (an Inbox started inside an agent's thread has its
 *    T3CODE_THREAD_ID). T3 queues the message behind a running turn;
 *  - the command sends no request id, and two sends are two turns. So each
 *    send is claimed on disk first (`createT3Claims`), and only "No running
 *    T3 Code server" (decided before any request) gives the claim up at once.
 *    Any other failure, a call that ran out of time, or an Inbox stopped mid-
 *    call keeps it, and the thread is read back (`read`): the reply's id on
 *    its words' first line means T3 took it. Only T3's state says it is not
 *    there and may go again (`t3StateHolds`): `t3 thread show` lists the
 *    latest messages only, with no times, and leaves out one T3 has queued
 *    behind a running turn.
 *
 * On Windows the program `t3.cmd` starts runs directly, never through cmd.exe, which would read the text again
 * (inbox-windows-app-cli.ts); a `t3.cmd` of another shape is not used.
 */

import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { INBOX_T3_HOST, isT3ThreadId, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxT3ClaimName } from "@plannotator/shared/inbox/claims";
import { agentHomeAllowed, type AgentEnvironment } from "./inbox-agents";
import { appCliOf, type AppCli } from "./inbox-windows-app-cli";
import { envPathOf } from "./env-path";
import { syncSection } from "./inbox-perf";

/** One `t3 thread` call may take this long. */
export const INBOX_T3_SEND_TIMEOUT_MS = 30_000;
/** How often a reply that waits on a closed T3 looks for it again. */
export const INBOX_T3_PROBE_MS = 2_000;
/** A T3 server younger than this may not have loaded its threads: a "not found" then is not believed. */
export const INBOX_T3_SETTLE_MS = 30_000;
/** A send that did not say how it went is read back no sooner than this after it: T3 may still be writing it. */
export const INBOX_T3_READ_BACK_AFTER_MS = 5_000;
/** How many of the thread's latest messages a read-back looks at. */
const READ_BACK_MESSAGES = 50;
/** What a read-back keeps of T3's answer (one reply's words can be 100 kB). */
const READ_BACK_MAX_BYTES = 4 * 1024 * 1024;
/** A Codex thread T3 has no thread for is not looked up again for this long. */
const LOOKUP_MISS_TTL_MS = 5_000;
/** A thread `t3 thread show` found, believed this long before asking again. */
const SHOWN_TTL_MS = 5 * 60_000;

/** What T3's command says when no server runs for its home: decided from the runtime file, before any request (cli/thread.ts). */
const T3_NOT_RUNNING = /^No running T3 Code server uses /;
/** What T3's command says for a thread it does not have (cli/thread.ts, mcp/threadAccess.ts), on its last line. */
const T3_THREAD_GONE = /^Thread .+ (was not found|is no longer available)\.$/;

/** The variables the `t3` command gets from this process: nothing that names an agent, a session or a token. */
const T3_ENV_KEYS = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES"];
const T3_WINDOWS_ENV_KEYS = ["USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT"];

export type T3LocalSend =
  /** T3 took it: a new turn now, or queued behind the running one. */
  | { sent: true }
  /** No T3 server runs for this home: nothing was sent. */
  | { notRunning: string }
  /**
   * Anything else: it may have gone. `failed`: T3's command ended by itself
   * with an error (not out of time): `thread_gone` when T3 has no such thread
   * (nothing was taken), `error` for any other (a turn may still have gone in).
   */
  | { unknown: string; failed?: "thread_gone" | "error" };

/**
 * Which way a reply to a T3 thread went, or that it waits: `mod` (the Claude Code mod in the thread's Claude),
 * `t3_send` (`t3 thread send` here), `grant` (a saved grant over T3's MCP), `waiting` (with the `t3_wait` reason).
 * The Inbox's debug log writes one line for each (`t3_route`): ids and these words only, never the reply's text.
 */
export interface T3Route {
  route: "mod" | "t3_send" | "grant" | "waiting";
  /** `claude`: the Claude Code mod took it; `t3`: the T3 wake (a thread filed as its T3 thread, whichever agent T3 runs there); `codex`: the Codex wake (a Codex thread T3 runs). */
  agent: "claude" | "t3" | "codex";
  /** The Inbox's thread and the reply's id. */
  thread: string;
  reply: string;
  reason?: string;
}

/**
 * What the thread says of a reply: `present` (its agent has it), `queued` (T3 holds it behind the running turn), `removed`
 * (its turn was cancelled before it began: taken out of T3's queue there), `absent`, `gone` (no such thread), or `unknown`.
 */
export type T3ReadBack = "present" | "queued" | "removed" | "absent" | "gone" | "unknown";

/** `message`: T3's own id of it, which its words changed there and its move into the running turn keep. */
export interface T3Look {
  said: T3ReadBack;
  message: string | null;
}

export interface T3Local {
  /** Whether T3's `t3` command is on this machine and can be used (a test run's only in a scratch home). */
  installed(): boolean;
  /** Whether a T3 server runs for this home now. */
  running(): boolean;
  /** Whether that server has run long enough (INBOX_T3_SETTLE_MS) that a "not found" from it is believed. */
  settled(): boolean;
  /** Calls `fn` once, as soon as `running()` says yes (looked at every INBOX_T3_PROBE_MS). */
  onceRunning(fn: () => void): void;
  /** Calls `fn` once, as soon as `running()` says no (looked at every INBOX_T3_PROBE_MS). */
  onceStopped(fn: () => void): void;
  /** Whether T3 here has the thread (`t3 thread show`); false when it cannot say. */
  has(t3Thread: string): Promise<boolean>;
  send(t3Thread: string, text: string, signal?: AbortSignal): Promise<T3LocalSend>;
  /** Reads the thread for a user message whose first line ends with `(<marker>)`. */
  read(t3Thread: string, marker: string): Promise<T3ReadBack>;
  /** The same from T3's state alone: no `t3` command runs, so it can be asked every second. `message`: T3's id of it, once known. */
  look(t3Thread: string, marker: string, message?: string | null): Promise<T3Look>;
  /** The T3 thread that runs this Codex thread; null when T3's state names none or cannot be read. */
  threadOfCodexThread(codexThread: string): Promise<string | null>;
  stop(): void;
}

/** `$T3CODE_HOME` (as T3 reads it, `~` expanded), else `~/.t3`. */
export function t3HomeOf(environment: AgentEnvironment): string {
  const value = environment.env.T3CODE_HOME?.trim();
  if (value) {
    const expanded = value === "~" ? environment.homeDir : value.startsWith("~/") ? join(environment.homeDir, value.slice(2)) : value;
    if (isAbsolute(expanded)) return resolve(expanded);
  }
  return join(environment.homeDir, ".t3");
}

/** The `t3` launcher T3's desktop app writes in its home (`DesktopCliShim.launcherPath`). */
export function t3LauncherOf(environment: AgentEnvironment): string {
  return join(t3HomeOf(environment), "bin", environment.platform === "win32" ? "t3.cmd" : "t3");
}

/** The `t3` command to run for this environment: the desktop app's launcher in T3's home, else a `t3` on PATH; null when neither is there. */
export function t3CommandOf(environment: AgentEnvironment): string | null {
  const desktop = t3LauncherOf(environment);
  if (existsSync(desktop)) return desktop;
  return environment.which("t3");
}

export function t3CallOf(environment: AgentEnvironment, command: string): AppCli {
  const cli = appCliOf(command, environment.platform, environment.which) ?? { argv: [command], env: {} };
  return { argv: cli.argv, env: { ...t3ChildEnv(environment), ...cli.env } };
}

/** The env a `t3` call gets: only T3_ENV_KEYS from `environment`, and T3's home. Never an agent's, a session's or a token's name. */
export function t3ChildEnv(environment: AgentEnvironment): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of T3_ENV_KEYS) {
    const value = environment.env[key];
    if (value !== undefined) env[key] = value;
  }
  if (environment.platform === "win32") {
    for (const [key, value] of Object.entries(environment.env)) if (value !== undefined && T3_WINDOWS_ENV_KEYS.includes(key.toUpperCase())) env[key] = value;
    const path = envPathOf(environment.env, environment.platform);
    if (path !== undefined) env.PATH = path;
  }
  env.T3CODE_HOME = t3HomeOf(environment);
  return env;
}

/** The T3 server of this home as its runtime file says (serverRuntimeState.ts): its start, when the process it names is alive. */
export function t3ServerOf(t3Home: string): { startedAt: number } | null {
  const path = join(t3Home, "userdata", "server-runtime.json");
  let state: { pid?: unknown; startedAt?: unknown };
  try {
    state = JSON.parse(readFileSync(path, "utf8")) as typeof state;
  } catch {
    return null;
  }
  const { pid } = state;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EPERM") return null;
  }
  const said = typeof state.startedAt === "string" ? Date.parse(state.startedAt) : Number.NaN;
  let written = Number.NaN;
  try {
    written = statSync(path).mtimeMs;
  } catch {
    // Read a moment ago.
  }
  // The later of the two: a file rewritten for a new start with an old time is still a new start.
  const startedAt = Math.max(Number.isFinite(said) ? said : 0, Number.isFinite(written) ? written : 0);
  return { startedAt };
}

export function t3ServerRunning(t3Home: string): boolean {
  return t3ServerOf(t3Home) !== null;
}

/** Reads T3's state database, opened read only; null on any failure (no file, another schema, a lock). */
async function withT3State<T>(t3Home: string, read: (db: Database) => T | null): Promise<T | null> {
  const path = join(t3Home, "userdata", "statev2.sqlite");
  if (!existsSync(path)) return null;
  try {
    const { Database } = await import("bun:sqlite");
    const db = new Database(path, { readonly: true });
    try {
      // T3 writes while it runs: a moment's lock is waited out.
      db.run("PRAGMA busy_timeout = 2000");
      return read(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** T3's state of another shape is not read. */
function hasColumns(db: Database, table: string, names: readonly string[]): boolean {
  const columns = new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: unknown }[]).map((column) => column.name));
  return names.every((name) => columns.has(name));
}

/**
 * The T3 thread whose Codex provider thread has this native id, from T3's
 * projection (`orchestration_v2_projection_provider_threads`, its row's
 * `thread_id` and `payload_json.nativeThreadRef`); null when it names none.
 */
export async function t3ThreadOfCodexThread(t3Home: string, codexThread: string): Promise<string | null> {
  return withT3State(t3Home, (db) => {
    if (!hasColumns(db, "orchestration_v2_projection_provider_threads", ["thread_id", "payload_json"])) return null;
    const rows = db
      .query(
        `SELECT DISTINCT thread_id FROM orchestration_v2_projection_provider_threads
         WHERE thread_id IS NOT NULL
           AND json_extract(payload_json, '$.driver') = 'codex'
           AND lower(json_extract(payload_json, '$.nativeThreadRef.nativeId')) = lower(?)
         LIMIT 2`,
      )
      .all(codexThread) as { thread_id: unknown }[];
    // Two T3 threads on one Codex thread: not knowing which, none is picked.
    return rows.length === 1 && typeof rows[0]!.thread_id === "string" ? rows[0]!.thread_id : null;
  });
}

/**
 * Whether T3's state holds this reply in the thread: as a user message (by T3's id of it once known, else by its first
 * line), which its turn's run says is with the agent, queued or removed; or as the answer to a question the thread
 * waited on (what `t3 thread send` makes of it then). "unknown" when the state cannot be read or knows no message of
 * the thread.
 */
export async function t3StateHolds(t3Home: string, t3Thread: string, marker: string, message: string | null = null): Promise<T3Look> {
  const said = await withT3State(t3Home, (db): T3Look | null => {
    if (!hasColumns(db, "orchestration_v2_projection_messages", ["message_id", "thread_id", "role", "payload_json"])) return null;
    if (!hasColumns(db, "orchestration_v2_projection_runtime_requests", ["thread_id", "payload_json"])) return null;
    if (!db.query("SELECT 1 FROM orchestration_v2_projection_messages WHERE thread_id = ? LIMIT 1").get(t3Thread)) return null;
    const named = `(${marker})`;
    const messages = db
      .query("SELECT message_id AS id, run_id AS run, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'user' AND (message_id = ? OR instr(payload_json, ?) > 0)")
      .all(t3Thread, message, named) as { id: string; run: unknown; text: unknown }[];
    const held = messages.filter(({ id, text }) => id === message || namesReply(text, marker));
    if (held.length > 0) {
      const runs = hasColumns(db, "orchestration_v2_projection_runs", ["run_id", "status", "payload_json"]) ? db.query("SELECT status, json_extract(payload_json, '$.startedAt') AS started FROM orchestration_v2_projection_runs WHERE run_id = ?") : null;
      const each = held.map(({ run }) => {
        const its = typeof run === "string" ? (runs?.get(run) as { status: unknown; started: unknown } | null | undefined) : null;
        if (its?.status === "queued") return "queued" as const;
        return its?.status === "cancelled" && its.started === null ? ("removed" as const) : ("present" as const);
      });
      return { said: each.find((one) => one === "present") ?? each.find((one) => one === "queued") ?? "removed", message: held[0]!.id };
    }
    const answered = db.query("SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ? AND instr(payload_json, ?) > 0 LIMIT 1").get(t3Thread, named);
    return { said: answered ? "present" : "absent", message: null };
  });
  return said ?? { said: "unknown", message: null };
}

const namesReply = (text: unknown, marker: string) => typeof text === "string" && text.split("\n", 1)[0]!.trimEnd().endsWith(`(${marker})`);

/** Whether T3's answer to `thread show --json` lists a user message whose first line names this reply; never that it is not there. */
export function t3ReadBackOf(json: string, marker: string): "present" | "unknown" {
  let messages: unknown;
  try {
    messages = (JSON.parse(json) as { messages?: unknown }).messages;
  } catch {
    return "unknown";
  }
  if (!Array.isArray(messages)) return "unknown";
  return (messages as { role?: unknown; text?: unknown }[]).some((message) => message?.role === "user" && namesReply(message.text, marker)) ? "present" : "unknown";
}

/**
 * What T3's command says of a call: its last line, since T3 may log first (a fresh home's migrations). When that line
 * only closes what an error printed over several lines, the whole of it.
 */
export function t3SaidOf(output: string): string {
  const lines = output.split("\n").filter((line) => line.trim());
  let from = lines.length - 1;
  if (/^[\s\]})]+[,;]?$/.test(lines[from] ?? "")) while (from > 0 && /^[\s\]})]/.test(lines[from]!)) from--;
  return lines.slice(Math.max(from, 0)).map((line) => line.trim()).join(" ").slice(0, 300);
}

/**
 * The `t3` command the Inbox may run for this environment, or null (`T3Local.installed`). A test run reads agent
 * files only in a scratch home (never the person's real ~/.t3), and takes only a `t3` in a temp folder too (never one
 * a real T3CODE_HOME or PATH names), as the T3 launch host's. Files and PATH only: nothing is run.
 */
export function t3UsableCommandOf(environment: AgentEnvironment): string | null {
  if (!agentHomeAllowed(environment)) return null;
  const command = t3CommandOf(environment);
  return command && appCliOf(command, environment.platform, environment.which) && agentHomeAllowed({ homeDir: command, env: environment.env }) ? command : null;
}

export function createT3Local(options: {
  environment: AgentEnvironment;
  now?: () => number;
  sendTimeoutMs?: number;
  probeMs?: number;
  settleMs?: number;
}): T3Local {
  const { environment } = options;
  const now = options.now ?? Date.now;
  const home = () => t3HomeOf(environment);
  // A test run reads agent files only in a scratch home (never the person's real ~/.t3).
  const allowed = () => agentHomeAllowed(environment);
  const launcher = (): string | null => t3UsableCommandOf(environment);
  const installed = () => launcher() !== null;
  const server = () => (installed() ? t3ServerOf(home()) : null);
  const running = () => server() !== null;
  const settled = () => {
    const up = server();
    return up !== null && Date.now() - up.startedAt >= (options.settleMs ?? INBOX_T3_SETTLE_MS);
  };

  /** What waits for T3 to run, and for it to stop: one probe looks for both. */
  const waiting = new Set<() => void>();
  const leaving = new Set<() => void>();
  let probe: ReturnType<typeof setInterval> | null = null;
  const look = () => {
    const side = running() ? waiting : leaving;
    const due = [...side];
    side.clear();
    if (waiting.size === 0 && leaving.size === 0 && probe) {
      clearInterval(probe);
      probe = null;
    }
    for (const fn of due) fn();
  };
  const probeSoon = () => {
    if (probe) return;
    probe = setInterval(() => syncSection("timer:t3-probe", look), options.probeMs ?? INBOX_T3_PROBE_MS);
    (probe as { unref?: () => void }).unref?.();
  };

  const run = async (args: string[], extra: { signal?: AbortSignal; stdin?: string; outputCap?: number } = {}) => {
    const call = t3CallOf(environment, launcher() ?? t3LauncherOf(environment));
    const result = await environment.run([...call.argv, "thread", ...args], {
      timeoutMs: options.sendTimeoutMs ?? INBOX_T3_SEND_TIMEOUT_MS,
      env: call.env,
      cleanEnv: true,
      ...extra,
    });
    return { result, last: t3SaidOf(`${result.stderr}\n${result.stdout}`) };
  };

  const found = new Map<string, string>();
  const missed = new Map<string, number>();
  const shown = new Map<string, number>();
  return {
    installed,
    running,
    settled,
    onceRunning: (fn) => {
      waiting.add(fn);
      probeSoon();
    },
    onceStopped: (fn) => {
      leaving.add(fn);
      probeSoon();
    },
    has: async (t3Thread) => {
      const at = shown.get(t3Thread);
      if (at !== undefined && now() - at < SHOWN_TTL_MS) return true;
      if (!running()) return false;
      const { result } = await run(["show", t3Thread, "--messages", "0", "--json"]);
      if (result.timedOut || result.exitCode !== 0) return false;
      shown.set(t3Thread, now());
      return true;
    },
    send: async (t3Thread, text, signal) => {
      if (!installed()) return { notRunning: "no t3 command here" };
      const { result, last } = await run(["send", t3Thread, "-", "--json"], { stdin: text, ...(signal ? { signal } : {}) });
      if (result.exitCode === 0 && !result.timedOut) {
        shown.set(t3Thread, now());
        return { sent: true };
      }
      if (result.timedOut) return { unknown: "no answer" };
      if (T3_NOT_RUNNING.test(last)) return { notRunning: last };
      return { unknown: last || `exit ${result.exitCode}`, failed: T3_THREAD_GONE.test(last) ? "thread_gone" : "error" };
    },
    read: async (t3Thread, marker) => {
      if (!running()) return "unknown";
      const { result, last } = await run(["show", t3Thread, "--messages", String(READ_BACK_MESSAGES), "--json"], { outputCap: READ_BACK_MAX_BYTES });
      if (result.timedOut) return "unknown";
      if (result.exitCode !== 0) {
        if (!T3_THREAD_GONE.test(last) || !settled()) return "unknown";
        shown.delete(t3Thread);
        return "gone";
      }
      return t3ReadBackOf(result.stdout, marker) === "present" ? "present" : (await t3StateHolds(home(), t3Thread, marker)).said;
    },
    look: (t3Thread, marker, message) => t3StateHolds(home(), t3Thread, marker, message),
    threadOfCodexThread: async (codexThread) => {
      const known = found.get(codexThread);
      if (known) return known;
      const miss = missed.get(codexThread);
      if (miss !== undefined && now() - miss < LOOKUP_MISS_TTL_MS) return null;
      if (!allowed()) return null;
      const thread = await t3ThreadOfCodexThread(home(), codexThread);
      if (thread) {
        found.set(codexThread, thread);
        missed.delete(codexThread);
      } else missed.set(codexThread, now());
      return thread;
    },
    stop: () => {
      if (probe) clearInterval(probe);
      probe = null;
      waiting.clear();
      leaving.clear();
    },
  };
}

// ── The claim on each send, and the way through T3 both wakes share ──

/** One claim per reply and session (`<root>/<reply>.<session hash>/claim.json`; each wake has its own root): made before a send, kept while it may have gone. */
export interface T3Claims {
  has(itemId: string, session: string): boolean;
  /** When the claim was made, null when there is none. */
  madeAt(itemId: string, session: string): number | null;
  make(itemId: string, session: string, t3Thread: string): boolean;
  /** The T3 thread the claimed send went into, null when there is no claim. */
  threadOf(itemId: string, session: string): string | null;
  /** T3 holds the claimed send behind its thread's running turn: kept with the claim, so an Inbox restart knows it too. */
  noteQueued(itemId: string, session: string, message: string | null): void;
  /** T3's own id of that message, and when T3 itself was last asked about it (`noteAsked`); null when it is not held so. */
  queued(itemId: string, session: string): { message: string | null; asked: number } | null;
  noteAsked(itemId: string, session: string): void;
  /** It was taken out of T3's queue there: no claim holds it, so it can be taken back, and it is never sent again. */
  noteRemoved(itemId: string, session: string): void;
  removed(itemId: string, session: string): boolean;
  /** As removed, but T3's state only lacks it (another state file): it may come back, and `asked` is when it was last looked for. */
  noteMissing(itemId: string, session: string): void;
  missing(itemId: string, session: string): { thread: string; message: string | null; asked: number } | null;
  /** T3 shows it again: held as before. */
  back(itemId: string, session: string): void;
  drop(itemId: string, session: string): void;
  /** Every claim on disk, as `<item>.<session>` keys. */
  keys(): string[];
}

/** The claim folder of the T3 wake's own sends. */
export const INBOX_T3_CLAIMS = "t3-send";
/** The claim folder of the Codex wake's sends into T3 threads; the T3 wake reads it, so one item starts one turn. */
export const INBOX_T3_CODEX_CLAIMS = "t3-send-codex";

/** Whether the item goes to the T3 thread `session` through a wake: a waking tag, addressed to it, or a reply to what it wrote (whether or not that was promised a wake). */
export function t3WakesItem(store: Pick<InboxStore, "isOwner" | "message">, item: InboxMessage, session: string): boolean {
  if (!store.isOwner(item, session)) return item.tags?.some((tag) => tag.session === session && tag.host === INBOX_T3_HOST && tag.wakes) ?? false;
  if (item.to) return item.to.host === INBOX_T3_HOST && isT3ThreadId(item.to.session);
  const asked = item.reply_to ? store.message(item.reply_to) : null;
  return asked?.author.kind === "agent" && asked.author.host === INBOX_T3_HOST && isT3ThreadId(asked.author.session);
}

export function createT3Claims(root: string, now: () => number = Date.now): T3Claims {
  // A session id is opaque and may be long: two T3 threads must never share a folder.
  const dirOf = (itemId: string, session: string) => join(root, inboxT3ClaimName(itemId, session));
  const removedOf = (itemId: string, session: string) => `${dirOf(itemId, session)}.removed`;
  const missingOf = (itemId: string, session: string) => join(removedOf(itemId, session), "missing");
  const read = (file: string): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const noteRemoved = (itemId: string, session: string) => {
    try {
      renameSync(dirOf(itemId, session), removedOf(itemId, session));
    } catch {
      // Kept as a claim: looked for again, never sent.
    }
  };
  const queued = (itemId: string, session: string): { message: string | null; asked: number } | null => {
    try {
      const { message, asked } = JSON.parse(readFileSync(join(dirOf(itemId, session), "queued"), "utf8")) as { message?: unknown; asked?: unknown };
      return { message: typeof message === "string" ? message : null, asked: typeof asked === "number" ? asked : 0 };
    } catch {
      return null;
    }
  };
  const writeQueued = (itemId: string, session: string, mark: { message: string | null; asked: number }) => {
    try {
      writeFileSync(join(dirOf(itemId, session), "queued"), JSON.stringify(mark));
    } catch {
      // Looked for in T3's state again on the next try.
    }
  };
  return {
    has: (itemId, session) => existsSync(dirOf(itemId, session)),
    madeAt: (itemId, session) => {
      const dir = dirOf(itemId, session);
      try {
        const at = Date.parse((JSON.parse(readFileSync(join(dir, "claim.json"), "utf8")) as { at?: string }).at ?? "");
        if (Number.isFinite(at)) return at;
      } catch {
        // Made by a call that stopped before it wrote its claim.
      }
      try {
        return statSync(dir).mtimeMs;
      } catch {
        return null;
      }
    },
    make: (itemId, session, t3Thread) => {
      const dir = dirOf(itemId, session);
      try {
        mkdirSync(root, { recursive: true });
        mkdirSync(dir);
      } catch {
        return false;
      }
      try {
        writeFileSync(join(dir, "claim.json"), `${JSON.stringify({ item: itemId, session, thread: t3Thread, at: new Date(now()).toISOString() })}\n`);
      } catch {
        // The folder alone holds the claim.
      }
      return true;
    },
    noteQueued: (itemId, session, message) => {
      const mark = queued(itemId, session);
      if (!mark || (message && !mark.message)) writeQueued(itemId, session, { message, asked: mark?.asked ?? now() });
    },
    queued,
    noteAsked: (itemId, session) => writeQueued(itemId, session, { message: queued(itemId, session)?.message ?? null, asked: now() }),
    noteRemoved,
    noteMissing: (itemId, session) => {
      noteRemoved(itemId, session);
      try {
        writeFileSync(missingOf(itemId, session), JSON.stringify({ asked: now() }));
      } catch {
        // As removed: not looked for again.
      }
    },
    missing: (itemId, session) => {
      const { asked } = read(missingOf(itemId, session));
      const { thread } = read(join(removedOf(itemId, session), "claim.json"));
      const { message } = read(join(removedOf(itemId, session), "queued"));
      return typeof asked === "number" && typeof thread === "string" ? { thread, message: typeof message === "string" ? message : null, asked } : null;
    },
    back: (itemId, session) => {
      try {
        renameSync(removedOf(itemId, session), dirOf(itemId, session));
        rmSync(join(dirOf(itemId, session), "missing"), { force: true });
      } catch {
        // Looked for again later.
      }
    },
    removed: (itemId, session) => existsSync(removedOf(itemId, session)),
    threadOf: (itemId, session) => {
      try {
        return (JSON.parse(readFileSync(join(dirOf(itemId, session), "claim.json"), "utf8")) as { thread?: string }).thread ?? null;
      } catch {
        return null;
      }
    },
    drop: (itemId, session) => {
      try {
        for (const dir of [dirOf(itemId, session), removedOf(itemId, session)]) rmSync(dir, { recursive: true, force: true });
      } catch {
        // Left behind: a later sweep tries again.
      }
    },
    keys: () => {
      let names: string[] = [];
      try {
        names = readdirSync(root);
      } catch {
        return [];
      }
      const out: string[] = [];
      for (const name of names) {
        try {
          const claim = JSON.parse(readFileSync(join(root, name, "claim.json"), "utf8")) as { item?: unknown; session?: unknown };
          if (typeof claim.item === "string" && typeof claim.session === "string") out.push(`${claim.item}.${claim.session}`);
        } catch {
          // Names no item: left for the sweep that made it.
        }
      }
      return out;
    },
  };
}

/** How often T3 itself is asked (`t3 thread show`) about a reply its state says it still holds. */
export const T3_QUEUE_ASK_MS = 5 * 60_000;

/**
 * A reply T3 held no longer waits for `session`: the agent read it in the Inbox, before its own turn there. That is its
 * delivery, unless it was taken back or another agent read it. False while it does still wait.
 */
export function settleQueued(store: Pick<InboxStore, "pendingRepliesFor" | "deliveryIdOf" | "message" | "heldBy" | "recordDelivery" | "recordT3Wait" | "sessionMachine">, id: string, session: string, host: string): boolean {
  // Kept by an earlier version for a linked computer's agent: never this computer's to call delivered.
  if ((store.sessionMachine(session) ?? "here") !== "here") return true;
  if (store.pendingRepliesFor(new Set([session]), { tags: true }).get(session)?.some((item) => store.deliveryIdOf(item, session) === id)) return false;
  const item = store.message(id);
  const by = item ? store.heldBy(item) : null;
  try {
    if (by?.by === "read" && by.session && by.session !== session) store.recordT3Wait(id, null, session);
    else if (!item?.taken_back_at) store.recordDelivery(id, { host, session });
  } catch {
    // Gone, or no longer this session's.
  }
  return true;
}

/** One that T3's state lacked is looked for every `T3_QUEUE_ASK_MS`: `back` when T3 has it again, when to look next, or null for one that is not looked for. */
export async function lookForMissing(input: { local: T3Local | undefined | null; claims: T3Claims; itemId: string; session: string; marker: string; now: () => number }): Promise<"back" | number | null> {
  const { local, claims, itemId, session, now } = input;
  const lost = claims.missing(itemId, session);
  if (!lost || !local?.installed()) return null;
  if (now() - lost.asked < T3_QUEUE_ASK_MS) return lost.asked + T3_QUEUE_ASK_MS;
  const { said } = await local.look(lost.thread, input.marker, lost.message ?? undefined);
  if (said === "queued" || said === "present") return claims.back(itemId, session), "back";
  claims.noteMissing(itemId, session);
  return now() + T3_QUEUE_ASK_MS;
}

/**
 * What one try through `t3 thread send` came to:
 *  - `delivered`: its agent has it, or T3 took it and does not show whether it still waits;
 *  - `queued`: T3 took it and holds it behind the running turn: the claim is kept, and it is looked at again until that turn is over;
 *  - `closed`: no T3 server runs here, nothing was sent (no claim is kept);
 *  - `removed`: it was taken out of T3's queue there: its agent never got it, and it is not sent again;
 *  - `retry`: T3 did not take it (the thread read back without it): the claim is gone, try again later;
 *  - `gone`: T3 here has no such thread (the claim is gone);
 *  - `checking`: it may have gone: the claim is kept, and the thread is read back on a later try.
 */
export type T3Try = "delivered" | "queued" | "removed" | "closed" | "retry" | "gone" | "checking";

export async function tryThroughT3(input: {
  local: T3Local;
  claims: T3Claims;
  itemId: string;
  session: string;
  t3Thread: string;
  /** The reply's id as the first line of `text` names it. */
  marker: string;
  text: string;
  now: () => number;
  signal?: AbortSignal;
  log?: (line: string) => void;
}): Promise<T3Try> {
  const { local, claims, itemId, session, t3Thread, marker, now } = input;
  if (claims.has(itemId, session)) {
    // Sent before with no answer, or cut short (an Inbox stopped mid-call): what the thread shows decides.
    const waited = claims.queued(itemId, session);
    const look = await local.look(t3Thread, marker, waited?.message);
    let shown = look.said;
    if (waited) {
      // T3's state may be an old file's, or of a shape not known here: T3 itself is asked now and then.
      if ((shown === "queued" || shown === "unknown") && local.running() && now() - waited.asked >= T3_QUEUE_ASK_MS) {
        claims.noteAsked(itemId, session);
        const asked = await local.read(t3Thread, marker);
        if (asked === "present" || asked === "gone") shown = asked;
      }
      if (shown === "unknown") shown = "queued";
      if (shown === "absent") return claims.noteMissing(itemId, session), "removed";
    }
    if (shown === "queued") return claims.noteQueued(itemId, session, look.message), "queued";
    if (shown === "removed") return claims.noteRemoved(itemId, session), "removed";
    if (shown === "present") return "delivered";
    if (shown === "gone") return claims.drop(itemId, session), "gone";
    if (!local.running()) return "checking";
    const made = claims.madeAt(itemId, session);
    if (made !== null && now() - made < INBOX_T3_READ_BACK_AFTER_MS) return "checking";
    const said = await local.read(t3Thread, marker);
    if (said === "queued") return claims.noteQueued(itemId, session, null), "queued";
    if (said === "removed") return claims.noteRemoved(itemId, session), "removed";
    if (said === "present") return "delivered";
    if (said === "unknown") return "checking";
    claims.drop(itemId, session);
    if (said === "gone") return "gone";
    input.log?.(`T3 did not take ${itemId} for thread ${t3Thread} (its thread does not show it); it goes again.`);
  }
  if (!local.running()) return "closed";
  if (!claims.make(itemId, session, t3Thread)) return "checking";
  const sent = await local.send(t3Thread, input.text, input.signal);
  if ("sent" in sent) {
    const { said, message } = await local.look(t3Thread, marker);
    if (said !== "queued") return "delivered";
    claims.noteQueued(itemId, session, message);
    return "queued";
  }
  if ("notRunning" in sent) {
    claims.drop(itemId, session);
    return "closed";
  }
  input.log?.(`t3 thread send for ${itemId} (thread ${t3Thread}) did not say it went (${sent.unknown}); the thread is read back before it goes again.`);
  return "checking";
}
