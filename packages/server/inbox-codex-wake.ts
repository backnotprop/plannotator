/**
 * The Codex wake: the person's reply, message or tag for a Codex thread goes
 * into that thread as a new turn, through `codex queue` (Codex CLI 0.149+).
 *
 * Codex has no Plannotator plugin to poll the Inbox, so the Inbox delivers
 * itself. A Codex session is learned from its MCP calls: the stdio shim
 * (`plannotator inbox mcp`) sends as `agent_host: "codex"`, `agent_session:
 * <thread id>` (Codex names its thread on every tool call,
 * `params._meta.threadId`), and the message is marked `wakes` when the call
 * comes from a thread that keeps running (its turn metadata's `turn_trigger`
 * is not `exec`: a `codex exec` run exits after its turn, so its agent reads
 * the thread) and this Inbox can run a Codex CLI that queues
 * (packages/server/inbox-mcp.ts). A command the thread's shell runs
 * (`plannotator inbox call`, CODEX_THREAD_ID) carries no turn metadata, so it
 * wakes for a thread that already woke from a call of its own, or one whose
 * rollout says it is an interactive thread (`codexRolloutKeepsRunning`: the
 * TUI or the apps, never `codex exec`), and that Codex has not disowned since. Then each item waiting for that session
 * (`InboxStore.pendingRepliesFor`) is handed to
 * `codex queue --thread=<id> --message=<the wake text>` exactly once:
 *
 *  - an idle thread starts the turn within about a second, a busy one gets it
 *    as its next turn when the current one ends (never mid-turn). For an
 *    unloaded thread, ask Codex to resume it in the same call if supported.
 *    Older CLIs and failed resumes leave the reply queued for the next resume;
 *  - every call adds an item to Codex's queue, so each item is claimed once,
 *    on disk (`inbox/codex-queue/<item id>.<thread id>/`, made with mkdir
 *    before the call), and never queued twice, across restarts too;
 *  - exit 0 means queued, not delivered: the item is "Delivered" once the
 *    thread calls an Inbox tool from a turn that started after it was queued
 *    (`x-codex-turn-metadata.turn_started_at_unix_ms`), or when that thread
 *    reads it itself (read_thread, `recordOwnRead`). When that read showed it
 *    whole and Codex's record of the call holds the answer, the copy still in
 *    Codex's queue is taken out (`thread/queue/delete`, inbox-codex-unqueue.ts),
 *    so it never runs again after the turn. A turn that starts while the
 *    call still runs counts, once the call exits 0. Until then the window says
 *    "Queued for Codex; it gets this as its next turn.";
 *  - a call that ran out of time may or may not have queued: it is kept
 *    claimed (never sent twice), never marked delivered by a turn, and the
 *    window says "Saved for Codex. It sees it when it next reads this thread.";
 *  - a call the Inbox's own end cut short: at the next start Codex's queue and
 *    the thread's record are asked for the item (inbox-codex-cut.ts). In
 *    either, it went; in neither, it is sent, unless a later reply of its
 *    thread went before it; that one, or one not known in INBOX_CODEX_CUT_WAIT_MS, is
 *    never sent again and the window says it was not delivered (`lost`). The
 *    thread's later items wait for that;
 *  - a thread Codex does not know (exit 1, "no rollout found") is ended: the
 *    reply is saved for the next agent, and the session is alive again the
 *    next time it calls the Inbox;
 *  - any other failure is tried again later (30 s, doubling to 10 min). With
 *    no Codex CLI found at all, nothing is retried on a timer: the reply waits
 *    for the next look (any person's item, a Codex thread's next message, a
 *    thread coming back, an Inbox restart).
 *
 * A thread T3 Code runs (its rollout's originator) is never queued: T3 runs a
 * turn Codex starts by itself out of the person's sight. Its items go into
 * the T3 thread through T3's own `t3` command (packages/server/inbox-t3-local.ts).
 * While T3 is closed they wait (`t3_wait`), and go in within seconds of T3
 * starting again; a send T3 may have taken (the command ran out of time) is
 * never sent again.
 *
 * A session the Inbox launched (packages/server/inbox-launch-codex.ts) is
 * asked first (`deliver`): its host puts the text in as a turn over the
 * `codex app-server` the Inbox runs for it, and it is delivered once Codex
 * shows it in the thread. One Codex holds in memory meanwhile (steered into
 * the running turn, or queued after it) is on record with that turn
 * (`queued.json` `launched`): an Inbox that ends first gives it back at its
 * next start, and the host sends it once (not again if the thread shows it
 * from that turn on). That
 * needs no `codex queue`, so it never waits for a Codex CLI that queues; only
 * `queue` from the host sends an item the CLI's way.
 *
 * The text goes to `codex queue` as an argument, so while the call runs (a
 * few hundred milliseconds) it can be read in the process list (`ps`) by
 * other processes of this user and, on a shared machine, by anyone who can
 * list processes.
 *
 * A sweep is one pass over the person's messages (bucketed by recipient), and
 * runs only when it can find something: a store line, a retry coming due, a
 * thread coming back, and once at start. No Send now
 * and no going in by itself after five minutes: Codex never takes a message
 * mid-turn.
 */

import { INBOX_ROWS_ASK_CLOSE, INBOX_ROWS_ASK_OPEN } from "@plannotator/core/inbox-types";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { lstat, open, readdir, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { INBOX_CODEX_HOST, INBOX_T3_HOST, codexCallWakes, codexCliQueues, codexThreadOfCall, isCodexThreadId, parseCodexCliVersion, type InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_TOOL_NAME, inboxWakeCommand, inboxWakeText, inboxWakeTogetherText, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { INBOX_BOARD_REQUEST_CLOSE, INBOX_BOARD_REQUEST_OPEN, INBOX_DECISION_ASK_CLOSE, INBOX_DECISION_ASK_OPEN } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { ASSISTANT_RELAY_FENCE_END_ROOM, closeAssistantRelayFence, hasAssistantRelayFence } from "@plannotator/core/inbox-cloud";
import { agentHomeAllowed, codexHome, type AgentEnvironment } from "./inbox-agents";
import { codexAppClis } from "@plannotator/shared/codex-cli";
import type { LaunchDelivery } from "./inbox-launch-host";
import { createT3Claims, INBOX_T3_CLAIMS, INBOX_T3_CODEX_CLAIMS, INBOX_T3_READ_BACK_AFTER_MS, lookForMissing, settleQueued, T3_QUEUE_ASK_MS, type T3Local, type T3Route, tryThroughT3, t3WakesItem } from "./inbox-t3-local";
import { ghostTagUnsettled } from "./inbox-wake-claims";
import { createWakeWaits, nextWakeRetry, sendInOrder, stillOwed, type WakeRetry } from "./inbox-wake-order";
import { createWakeRetryClock } from "./inbox-wake-retry-clock";
import { syncSection } from "./inbox-perf";
import { codexAnswerFits, codexCallIdOf, codexQueuedId, codexRolloutShows, codexUnqueue } from "./inbox-codex-unqueue";
import { codexHasItem, type CodexHas } from "./inbox-codex-cut";
import type { ToolResult } from "./inbox-mcp-result";


/** A read that showed a queued item whole: its call (`_meta.callId`), when, and where its look in the rollout starts. */
interface WholeRead {
  call: string;
  at: number;
  from: number;
  /** When the wait for its proof ends: the read is dropped and the queued copy stays. */
  until: number;
}

/** How often Codex's record is first looked at while a whole read waits for its proof; each look that finds nothing doubles it, up to 15 times. */
export const INBOX_CODEX_WHOLE_READ_LOOK_MS = 2_000;
/** How long a whole read waits for Codex's record of it (Codex closed, the rollout archived or continued elsewhere): then the copy stays. */
export const INBOX_CODEX_WHOLE_READ_WAIT_MS = 10 * 60_000;
/** How long a thread with no rollout found is not looked for again. */
const NO_ROLLOUT_MS = 3 * 60_000;

/** How soon Codex is asked again about an item whose call was cut short: twice "no" in a row, this far apart, is a no. */
export const INBOX_CODEX_CUT_LOOK_MS = 3_000;
/** How long that is tried before the item is `lost`. */
export const INBOX_CODEX_CUT_WAIT_MS = 2 * 60_000;

/** One `codex queue` may take this long. */
export const INBOX_CODEX_QUEUE_TIMEOUT_MS = 30_000;

/**
 * The longest message text handed to `codex queue`, in bytes: one argument on
 * Linux may not pass 128 KiB (MAX_ARG_STRLEN). A longer reply goes cut, with
 * a line saying where the rest is.
 */
export const INBOX_CODEX_MESSAGE_MAX_BYTES = 100_000;
export const INBOX_CODEX_WINDOWS_MESSAGE_MAX_BYTES = 24_000;

/** The folder of claims under `inbox/`. */
const QUEUE_DIR = "codex-queue";
const DEAD_DIR = "dead";
/** Items an app-server of a launched thread held unstarted when it ended: their next delivery asks `again`. */
const AGAIN_DIR = "again";
const RETRY_FIRST_MS = 30_000;
/** How soon an item its T3 thread gets itself is looked at again. */
const T3_ITSELF_LOOK_MS = 1_000;
/** Whole or not at all: an Inbox killed mid-write leaves the old file (or none), never half of the new one. */
const writeWhole = (file: string, text: string) => {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
};
const RETRY_MAX_MS = 10 * 60_000;
const CLI_FOUND_TTL_MS = 5 * 60_000;
const CLI_MISSING_TTL_MS = 60_000;
/** A thread whose rollout was not found is not looked for again for this long (a shell send from it is not woken meanwhile). */
const ROLLOUT_MISS_TTL_MS = 60_000;

/** What `codex queue` says for a thread it does not have (0.160: "no rollout found …"; a name: "No active session found …"). */
const UNKNOWN_THREAD = /no rollout found|no active session|thread not found|unknown thread|no such (thread|session)/i;

export interface InboxCodexCli {
  path: string;
  version: string;
}

export interface InboxCodexWake {
  /** The Codex CLI this Inbox would queue with (null: none that queues). Probed once a few minutes. */
  cli(): Promise<InboxCodexCli | null>;
  /** The last probe's answer, without waiting (null before the first one finished); a stale one is probed again in the background. */
  knownCli(): InboxCodexCli | null;
  /**
   * Whether a message from this host and session, sent by a tool call with
   * this `_meta`, wakes it: a Codex thread id, a Codex CLI that queues, and
   * the call from that thread and not from `codex exec`. A command its shell
   * runs says neither: it wakes only for a thread with a waking message of its
   * own (which a `codex exec` run never has, a Tidy or a tag only naming it)
   * or whose rollout names a source that keeps running (`codexRolloutKeepsRunning`),
   * and not one Codex disowned that no queue or turn has proved since.
   */
  wakes(host: unknown, session: unknown, meta: unknown): Promise<boolean>;
  /** Whether a reply sent to the thread now becomes its next turn, with no call of its own to go by; null when nothing here says. */
  wakesNow(session: string): Promise<boolean | null>;
  /** Whether T3 Code runs the thread (its rollout's originator): this wake never queues for it. */
  ownedByT3(session: string): Promise<boolean>;
  /**
   * How a session stands for the presence rules: `alive` (a Codex session the
   * Inbox wakes), `dead` (Codex did not know its thread), null (not a Codex
   * session the Inbox wakes).
   */
  status(session: string): "alive" | "dead" | null;
  /**
   * The thread called an Inbox tool, from a turn that started at `turnStartedAt`
   * (ms; null when the call does not say): it is there, and what was queued
   * before that turn started has reached it.
   */
  noteToolCall(session: string, turnStartedAt: number | null): void;
  /** The thread's read (its call's `_meta`) showed these items whole: their queued copies go once Codex records the answer. */
  noteWholeRead(session: string, ids: readonly string[], meta: unknown, answer: ToolResult): void;
  /**
   * Whether `codex queue` may or may not have queued this item for this
   * session (the call ran out of time, or the Inbox stopped while it ran):
   * the window says it is saved for the agent's next read, not queued.
   */
  uncertain(session: string, itemId: string): boolean;
  /** The items of `session` that are uncertain (see `uncertain`). */
  uncertainItems(session: string): string[];
  /** Whether this item's call was cut short and it stays unsent (nobody can say if it went, or a later one went before it): shown as not delivered. */
  lost(session: string, itemId: string): boolean;
  /** Its agent is up again: what a failed start made wait goes at the next look. */
  startedAgain(session: string): void;
  /** Look for items to queue now (the Inbox runs it on every store line and a retry coming due). */
  sweep(): Promise<void>;
  stop(): void;
}

/**
 * The Codex CLIs this Inbox may run, best first: the `codex` on PATH, else the apps' own (macOS; never under the test
 * sandbox). Only absolute paths that exist: a relative PATH entry would name another file wherever the Inbox runs. The
 * `codex` on PATH is the one the person uses: when there is one, an app's own CLI is never tried instead.
 */
export function codexCliCandidates(environment: AgentEnvironment, extraClis?: readonly string[]): string[] {
  const apps = extraClis ?? codexAppClis(environment.platform, environment.homeDir);
  // `which("codex")` falls back to an app's own CLI (packages/shared/codex-cli.ts): that one is no PATH `codex`, so every app's is tried.
  const onPath = environment.which("codex");
  const first = onPath && isAbsolute(onPath) && !codexAppClis(environment.platform, environment.homeDir).includes(onPath) ? [onPath] : [];
  return [...new Set((first.length > 0 ? first : apps).filter((path) => isAbsolute(path) && existsSync(path)))];
}

/**
 * The `session_meta.source` of a thread that keeps running after its turn, so
 * a queued message becomes a turn: the TUI (`cli`) and the apps and the IDE
 * extension (`vscode`). Never `exec` (it exits after its turn), `mcp`, a
 * subagent's, an internal or a custom one.
 */
const KEEPS_RUNNING_SOURCES = new Set(["cli", "vscode"]);
/** `codex exec`'s own originator: a rollout that says it is never woken, whatever its source. */
const EXEC_ORIGINATOR = "codex_exec";
/** The longest first line read from a rollout (its `session_meta` carries the thread's base instructions). */
const SESSION_META_MAX_BYTES = 4 * 1024 * 1024;

/** A regular file's first line, read up to `max` bytes; null when it is not one, cannot be read, or the line is longer. */
async function firstLineOf(path: string, max: number): Promise<string | null> {
  let file: FileHandle;
  try {
    // A FIFO or a device named like a rollout would block the open or the read: only a regular file is opened.
    if (!(await lstat(path)).isFile()) return null;
    file = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const parts: Buffer[] = [];
    let total = 0;
    while (total < max) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) break;
      const end = chunk.subarray(0, bytesRead).indexOf(0x0a);
      parts.push(Buffer.from(chunk.subarray(0, end >= 0 ? end : bytesRead)));
      if (end >= 0) return Buffer.concat(parts).toString("utf8");
      total += bytesRead;
    }
    return total > 0 && total < max ? Buffer.concat(parts).toString("utf8") : null;
  } catch {
    return null;
  } finally {
    await file.close().catch(() => {});
  }
}

/**
 * T3 Code's originator for the `codex app-server` it runs (T3 sets
 * `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`: "T3 Code"; older builds "t3code_desktop").
 * T3 runs a turn it did not start on such a thread out of sight, so `codex
 * queue` must never reach it.
 */
const T3_ORIGINATOR = /^t3[ _-]?code\b|^t3code_/i;

/** What a thread's rollout says of it. */
export interface CodexRolloutSaid {
  /** It keeps running after its turn (the TUI, the apps), so a queued message becomes a turn. */
  keepsRunning: boolean;
  /** T3 Code runs it (its originator). */
  t3: boolean;
}

/** What one rollout's first line says of `thread`; null when it is not its session_meta. */
function sessionMetaSays(line: string | null, thread: string): CodexRolloutSaid | null {
  if (!line) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  const { type, payload } = (record ?? {}) as { type?: unknown; payload?: { id?: unknown; source?: unknown; originator?: unknown } };
  if (type !== "session_meta" || !payload || typeof payload.id !== "string" || payload.id.toLowerCase() !== thread.toLowerCase()) return null;
  return {
    keepsRunning: typeof payload.source === "string" && KEEPS_RUNNING_SOURCES.has(payload.source) && payload.originator !== EXEC_ORIGINATOR,
    t3: typeof payload.originator === "string" && T3_ORIGINATOR.test(payload.originator),
  };
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * The day folders (`YYYY/MM/DD`) a thread's rollout was most likely made in:
 * a UUIDv7 thread id starts with its creation time (ms), and Codex files the
 * rollout under that day in its own local time, so that day and the days
 * either side (another time zone). Empty for an id that is not v7.
 */
export function codexRolloutDayFolders(thread: string): string[] {
  if (!isCodexThreadId(thread) || thread[14] !== "7") return [];
  const at = Number.parseInt(thread.replace(/-/g, "").slice(0, 12), 16);
  const pad = (n: number) => String(n).padStart(2, "0");
  const folders: string[] = [];
  for (const shift of [0, -DAY_MS, DAY_MS]) {
    const day = new Date(at + shift);
    const folder = join(String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
    if (!folders.includes(folder)) folders.push(folder);
  }
  return folders;
}

/**
 * Whether a Codex thread keeps running after its turn, as its own rollout
 * says (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl`, its
 * first line `session_meta` with `source` and `originator`): true for the TUI
 * and the apps, false for `codex exec` and the rest, null when no rollout of
 * that thread is found. Read only, and never blocking: the day folders the
 * thread id names first (`codexRolloutDayFolders`), then the rest, newest
 * first. For a command the thread's shell runs, which carries no turn
 * metadata to tell a typed turn from `codex exec`.
 */
export async function codexRolloutKeepsRunning(codexHomeDir: string, thread: string): Promise<boolean | null> {
  return (await codexRolloutSays(codexHomeDir, thread))?.keepsRunning ?? null;
}

/** What a thread's rollout says of it (`codexRolloutKeepsRunning`'s look), null when no rollout of it is found. */
export async function codexRolloutSays(codexHomeDir: string, thread: string): Promise<CodexRolloutSaid | null> {
  for await (const file of codexRolloutFiles(codexHomeDir, thread)) {
    const answer = sessionMetaSays(await firstLineOf(file, SESSION_META_MAX_BYTES), thread);
    if (answer !== null) return answer;
  }
  return null;
}

/** The rollout files named for a thread: in the day folders its id names first (`codexRolloutDayFolders`), then the rest, newest first. */
export async function* codexRolloutFiles(codexHomeDir: string, thread: string): AsyncGenerator<string> {
  if (!isCodexThreadId(thread)) return;
  const sessions = join(codexHomeDir, "sessions");
  const newestFirst = async (dir: string): Promise<string[]> => {
    try {
      return (await readdir(dir)).sort().reverse();
    } catch {
      return [];
    }
  };
  const suffix = `-${thread.toLowerCase()}.jsonl`;
  const likely = codexRolloutDayFolders(thread);
  const folders = async function* () {
    yield* likely;
    for (const year of await newestFirst(sessions)) {
      for (const month of await newestFirst(join(sessions, year))) {
        for (const day of await newestFirst(join(sessions, year, month))) if (!likely.includes(join(year, month, day))) yield join(year, month, day);
      }
    }
  };
  for await (const folder of folders()) {
    for (const file of await newestFirst(join(sessions, folder))) if (file.startsWith("rollout-") && file.toLowerCase().endsWith(suffix)) yield join(sessions, folder, file);
  }
}

/** The text a body is put in for, so the tool names are named only outside the person's words. */
const BODY_SLOT = "\u0000PLANNOTATOR_BODY\u0000";

/**
 * The wake text as Codex reads it: `inboxWakeText`, with the tools named as
 * Codex lists them (`send_message`, `read_thread` of the plannotator-inbox
 * MCP server, not the `plannotator_inbox` tool of Plannotator's own
 * connections). The person's words are never touched; the Inbox's own lines that open a body (`lead`) are worded too.
 */
export function codexWakeText(command: InboxReplyCommand): string {
  const { body } = inboxWakeCommand(command);
  const lead = command.moved && typeof command.lead === "string" && command.lead !== "" && body.startsWith(`${command.lead}\n\n`) ? `${command.lead}\n\n` : "";
  // Worded now and held by the host from here (Codex, Qwen, T3 Code): `queued`, so it never says "nothing open".
  const template = inboxWakeText({ ...command, body: `${lead}${BODY_SLOT}` }, Date.now(), { queued: true }).split(`${INBOX_TOOL_NAME} `).join("");
  return template.replace(BODY_SLOT, () => body.slice(lead.length));
}

/** Several items of one thread as one turn (`inboxWakeTogetherText`), worded as `codexWakeText`; one alone is unchanged. */
export function codexWakeTogetherText(commands: readonly InboxReplyCommand[]): string {
  return inboxWakeTogetherText(commands, Date.now(), codexWakeText);
}

/** The wake text, cut to `maxBytes` with a pointer to the thread when the reply is longer. */
export function codexQueueMessage(command: InboxReplyCommand, maxBytes = INBOX_CODEX_MESSAGE_MAX_BYTES): string {
  const clean = (text: string) => text.replace(/\u0000/g, "");
  const whole = clean(command.body);
  const full = codexWakeText({ ...command, body: whole });
  if (Buffer.byteLength(full) <= maxBytes) return full;
  // The Board request (compose's chip) or a Decision data Ask's instructions end the body: only the words before them
  // are cut, and they stay whole after the note.
  const closing = whole.endsWith(INBOX_ROWS_ASK_CLOSE) ? INBOX_ROWS_ASK_OPEN : whole.endsWith(INBOX_DECISION_ASK_CLOSE) ? INBOX_DECISION_ASK_OPEN : whole.endsWith(INBOX_BOARD_REQUEST_CLOSE) ? INBOX_BOARD_REQUEST_OPEN : null;
  const at = closing ? whole.lastIndexOf(`\n\n${closing}\n`) : -1;
  const tail = at >= 0 ? whole.slice(at) : "";
  const body = tail ? whole.slice(0, at) : whole;
  const note = `\n\n[Cut here: the rest is in the Inbox. read_thread with message_id ${command.id} shows it whole.]${tail}`;
  const overhead = Buffer.byteLength(codexWakeText({ ...command, body: note }));
  // The person's assistant's passed-on words: cut, then their fence closed before the note (core inbox-assistant-fence.ts).
  const fenced = hasAssistantRelayFence(body);
  const room = Math.max(0, maxBytes - overhead - 16 - (fenced ? ASSISTANT_RELAY_FENCE_END_ROOM : 0));
  // Cut on a character, never inside one.
  const bytes = Buffer.from(body);
  let cut = body;
  if (bytes.length > room) {
    let end = room;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    cut = bytes.subarray(0, end).toString("utf8");
  }
  return codexWakeText({ ...command, body: `${fenced ? closeAssistantRelayFence(cut) : cut}${note}` });
}

export function createInboxCodexWake(options: {
  store: InboxStore;
  environment: AgentEnvironment;
  /** The wake command for an item and the session it goes to (the bridge's `replyCommand`). */
  commandOf: (item: InboxMessage, session: string) => InboxReplyCommand;
  /** A launched session's host, asked before `codex queue` (the launch engine's `deliver`): `queue` lets the CLI carry it. */
  deliver?: (session: string, text: string, item: string, how?: { again?: string; queued?: (turn: string) => void }) => Promise<LaunchDelivery>;
  /** Whether a launch of this Inbox owns the session (its host can take an item with no Codex CLI that queues). */
  launched?: (session: string) => boolean;
  /** An item not to hand at all (a steps-only Tidy wake once steps are off: the server withdraws it). */
  skip?: (item: InboxMessage, session: string) => boolean;
  hold?: (session: string) => boolean;
  /** An item that waits here until its thread's turn is over: a Board card, which gets a turn of its own (`cardWaitsForTurn`). */
  waits?: (item: InboxMessage, session: string) => boolean;
  /** A thread T3 Code runs: how its items go into the T3 thread (inbox-t3-local.ts). Without it they wait in the Inbox. */
  t3?: T3Local;
  /** Whether the T3 wake can still deliver `item` to the T3 thread itself, or may have (`InboxT3Wake.delivers`). */
  t3Delivers?: (thread: string, item: InboxMessage) => boolean;
  /** An item `codex queue` took for a thread (at `at`, ms), and each one still waiting from before a restart: its turn's last words are looked for (inbox-codex-rollout.ts). */
  queued?: (session: string, item: string, at: number) => void;
  /** Where to look for a Codex CLI besides PATH. Default: the ChatGPT and Codex apps' own (macOS), never under the test sandbox. */
  extraClis?: readonly string[];
  now?: () => number;
  /** How long one `codex queue` may take. Default INBOX_CODEX_QUEUE_TIMEOUT_MS; tests shorten it. */
  queueTimeoutMs?: number;
  /** INBOX_CODEX_WHOLE_READ_LOOK_MS; tests shorten it. */
  wholeReadLookMs?: number;
  /** INBOX_CODEX_CUT_LOOK_MS and INBOX_CODEX_CUT_WAIT_MS; tests shorten them. */
  cutLookMs?: number;
  cutWaitMs?: number;
  /** Tests: count how often the rollouts are looked for and read. */
  rolloutFiles?: typeof codexRolloutFiles;
  rolloutShows?: typeof codexRolloutShows;
  log?: (line: string) => void;
  /** Each reply that went into a T3 thread, and each that starts to wait on T3 (the debug log's `t3_route` line). */
  route?: (route: T3Route) => void;
}): InboxCodexWake {
  const { store, environment } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => void process.stderr.write(`Inbox: ${line}\n`));
  const dir = join(store.dir, QUEUE_DIR);
  const deadDir = join(dir, DEAD_DIR);
  const againDir = join(dir, AGAIN_DIR);
  const stopping = new AbortController();

  // ── The CLI ──
  let cliAnswer: { cli: InboxCodexCli | null; at: number; resume?: boolean } | null = null;
  let cliProbe: Promise<InboxCodexCli | null> | null = null;
  const probe = async (): Promise<InboxCodexCli | null> => {
    for (const path of codexCliCandidates(environment, options.extraClis)) {
      const run = await environment.run([path, "--version"], { timeoutMs: 10_000, signal: stopping.signal });
      const version = parseCodexCliVersion(run.stdout);
      if (run.exitCode === 0 && codexCliQueues(version)) return { path, version: version!.join(".") };
    }
    return null;
  };
  const cli = (): Promise<InboxCodexCli | null> => {
    if (cliAnswer && now() - cliAnswer.at < (cliAnswer.cli ? CLI_FOUND_TTL_MS : CLI_MISSING_TTL_MS)) return Promise.resolve(cliAnswer.cli);
    cliProbe ??= probe()
      .catch(() => null)
      .then((found) => {
        cliAnswer = { cli: found, at: now() };
        return found;
      })
      .finally(() => {
        cliProbe = null;
      });
    return cliProbe;
  };

  // ── The sessions it wakes, and the ones Codex did not know ──
  let known: Set<string> | null = null;
  const knownSessions = (): Set<string> => (known ??= store.wakingSessionsOfHost(INBOX_CODEX_HOST));
  let woke: Set<string> | null = null;
  const wokeSessions = (): Set<string> => (woke ??= store.sessionsThatWoke(INBOX_CODEX_HOST));
  /** What each thread's rollout said (`codexRolloutSays`), once it said it: a thread's source and originator never change. */
  const rolloutSaid = new Map<string, CodexRolloutSaid>();
  /**
   * When a thread's rollout was last not found (ms): not looked for again for ROLLOUT_MISS_TTL_MS. The T3 check
   * keeps its own, so a look it made never stops a shell call's look.
   */
  const rolloutMissed = new Map<string, number>();
  const t3Missed = new Map<string, number>();
  /** A look running now, per thread: concurrent sends share it. */
  const rolloutLooks = new Map<string, Promise<CodexRolloutSaid | null>>();
  const rolloutOf = (session: string, misses = rolloutMissed): Promise<CodexRolloutSaid | null> => {
    const said = rolloutSaid.get(session);
    if (said !== undefined) return Promise.resolve(said);
    const missed = misses.get(session);
    if (missed !== undefined && now() - missed < ROLLOUT_MISS_TTL_MS) return Promise.resolve(null);
    // A test run reads agent files only in a scratch home (never the person's real ~/.codex).
    if (!agentHomeAllowed(environment)) return Promise.resolve(null);
    const running = rolloutLooks.get(session);
    if (running) return running;
    const look = codexRolloutSays(codexHome(environment), session)
      .catch(() => null)
      .then((answer) => {
        if (answer === null) misses.set(session, now());
        else {
          rolloutMissed.delete(session);
          t3Missed.delete(session);
          rolloutSaid.set(session, answer);
        }
        return answer;
      })
      .finally(() => rolloutLooks.delete(session));
    rolloutLooks.set(session, look);
    return look;
  };
  const rolloutKeepsRunning = async (session: string): Promise<boolean> => (await rolloutOf(session))?.keepsRunning === true;
  /** A thread T3 Code runs: never queued (T3 would run the turn out of sight); its items go to the T3 thread. */
  const ownedByT3 = async (session: string): Promise<boolean> => (await rolloutOf(session, t3Missed))?.t3 === true;
  /** Threads only a shell call took off `dead`: that call says nothing of Codex knowing them again, until a queue or a turn does. */
  const unproven = new Set<string>();
  const dead = new Set<string>();
  try {
    for (const session of readdirSync(deadDir)) if (isCodexThreadId(session)) dead.add(session);
  } catch {
    // None yet.
  }

  // ── Claims: one folder per item and session, made before the call ──
  const claimDir = (itemId: string, session: string) => join(dir, `${itemId}.${session}`);
  /** What was queued and not yet seen delivered, per session: item id -> when it was queued (ms). */
  const queued = new Map<string, Map<string, number>>();
  /** Calls running now, by claim key: when it was queued (ms), and whether a turn already took it (recorded on exit 0). */
  const inFlight = new Map<string, { at: number; session: string; itemId: string; taken: boolean }>();
  const claimed = new Set<string>();
  /**
   * Claims whose call may or may not have queued: it ran out of time, or the
   * Inbox stopped while it ran (until `settleCut` knows). Never sent again (no double send), never
   * marked delivered by a turn (the call may never have queued): the window
   * says the reply is saved for the agent's next read.
   */
  const uncertain = new Set<string>();
  /** The uncertain claims an Inbox that ended left mid-call, and when each was made (ms): Codex is asked about them. */
  const cut = new Map<string, { since: number; no: number }>();
  /** The uncertain claims Codex could not be asked about in time, or that a later reply overtook. */
  const lost = new Set<string>();
  /** Codex's own id for each item it holds in its queue (what `codex queue` printed), by claim key. */
  const queuedIds = new Map<string, string>();
  /**
   * Reads that showed a queued item whole, by claim key: the read's call, when, and where in the thread's rollout to
   * look for that call's output. The claim stays until it is found (the copy is taken out) or a later turn started.
   */
  const wholeReads = new Map<string, WholeRead>();
  /**
   * Claim keys a launched app-server held in memory when it ended (`againDir`), with the turn it held each for ("": not
   * known): given back, and asked `again` from that turn.
   */
  const handedAgain = new Map<string, string>();
  const markAgain = (key: string, turn: string | null) => {
    if (turn === (handedAgain.get(key) ?? null)) return;
    if (turn === null) handedAgain.delete(key);
    else handedAgain.set(key, turn);
    try {
      if (turn !== null) {
        mkdirSync(againDir, { recursive: true });
        writeWhole(join(againDir, key), turn);
      } else rmSync(join(againDir, key), { force: true });
    } catch {
      // Kept in memory.
    }
  };
  try {
    for (const key of readdirSync(againDir)) if (!key.endsWith(".tmp")) handedAgain.set(key, readFileSync(join(againDir, key), "utf8"));
  } catch {
    // None.
  }
  try {
    for (const name of readdirSync(dir)) {
      const dot = name.indexOf(".");
      if (dot <= 0) continue;
      const itemId = name.slice(0, dot);
      const session = name.slice(dot + 1);
      if (!isCodexThreadId(session)) continue;
      claimed.add(name);
      try {
        const record = JSON.parse(readFileSync(join(dir, name, "queued.json"), "utf8")) as { at?: unknown; timed_out?: unknown; uncertain?: unknown; lost?: unknown; queued_id?: unknown; whole_read?: Partial<WholeRead>; launched?: unknown; turn?: unknown };
        // Its app-server ended with that Inbox, and what it held in memory with it: the item waits again.
        if (record.launched === true) {
          markAgain(name, typeof record.turn === "string" ? record.turn : "");
          claimed.delete(name);
          rmSync(join(dir, name), { recursive: true, force: true });
          continue;
        }
        if (typeof record.at === "number" && record.timed_out !== true && record.uncertain !== true) {
          (queued.get(session) ?? queued.set(session, new Map()).get(session)!).set(itemId, record.at);
          options.queued?.(session, itemId, record.at);
        } else uncertain.add(name);
        if (record.lost === true) lost.add(name);
        if (typeof record.queued_id === "string" && !uncertain.has(name)) queuedIds.set(name, record.queued_id);
        const read = record.whole_read;
        if (read && typeof read.call === "string" && typeof read.at === "number" && typeof read.from === "number" && queuedIds.has(name)) wholeReads.set(name, { call: read.call, at: read.at, from: read.from, until: typeof read.until === "number" ? read.until : read.at + INBOX_CODEX_WHOLE_READ_WAIT_MS });
      } catch {
        // Claimed and never finished (the Inbox stopped mid-call): not known to have gone until Codex is asked.
        uncertain.add(name);
        cut.set(name, { since: statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0, no: 0 });
      }
    }
  } catch {
    // No claims yet.
  }
  const dropClaim = (itemId: string, session: string) => {
    store.handover.giveBack(itemId, session);
    claimed.delete(`${itemId}.${session}`);
    uncertain.delete(`${itemId}.${session}`);
    cut.delete(`${itemId}.${session}`);
    lost.delete(`${itemId}.${session}`);
    queuedIds.delete(`${itemId}.${session}`);
    wholeReads.delete(`${itemId}.${session}`);
    queued.get(session)?.delete(itemId);
    rmSync(claimDir(itemId, session), { recursive: true, force: true });
  };
  const delivered = (itemId: string, session: string) => {
    try {
      store.recordDelivery(itemId, { host: INBOX_CODEX_HOST, session });
    } catch {
      // Gone, or no longer this session's.
    }
    dropClaim(itemId, session);
  };

  /** Whether the item goes to `session` through a wake: its owner's message woke, it is addressed to it, or a waking tag. */
  const wakesItem = (item: InboxMessage, session: string): boolean => {
    if (!store.isOwner(item, session)) return item.tags?.some((tag) => tag.session === session && tag.host === INBOX_CODEX_HOST && tag.wakes) ?? false;
    if (item.to) return item.to.host === INBOX_CODEX_HOST;
    const asked = item.reply_to ? store.message(item.reply_to) : null;
    return asked?.author.kind === "agent" && asked.author.host === INBOX_CODEX_HOST && asked.wakes === true;
  };

  const retryAt = new Map<string, WakeRetry>();
  const waits = createWakeWaits(join(store.dir, "codex-queue-waits.json"));
  const failuresSaid = new Set<string>();
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** A sweep when the earliest retry comes due (never a timer that runs while nothing waits). */
  const retryClock = createWakeRetryClock(now);
  const scheduleRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const delay = stopping.signal.aborted ? null : retryClock([...retryAt.values()].map((retry) => [retry, retry.at] as const));
    if (delay === null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void sweep();
    }, delay);
    (retryTimer as { unref?: () => void }).unref?.();
  };

  /**
   * `path`: a Codex CLI that queues, or null when none was found (then only a launched session's host can take it).
   * False: the item waits, and the later ones of its thread with it (`sendInOrder`).
   */
  const queueOne = async (path: string | null, item: InboxMessage, session: string, resume: boolean): Promise<boolean> => {
    const id = store.deliveryIdOf(item, session);
    const key = `${id}.${session}`;
    const retry = retryAt.get(key);
    if (id === item.id && !store.handover.hand(item, session, "codex")) return true;
    try {
      mkdirSync(dir, { recursive: true });
      mkdirSync(claimDir(id, session));
    } catch {
      // Claimed already (another sweep, or before a restart).
      claimed.add(key);
      return true;
    }
    claimed.add(key);
    const text = codexQueueMessage(options.commandOf(item, session));
    const at = now();
    // An idle thread starts its turn while `codex queue` still runs; that turn's tool call is kept until the call exits 0.
    const flight = { at, session, itemId: id, taken: false };
    inFlight.set(key, flight);
    // A launched session: its host puts it in as a turn now (delivered once Codex shows it), or leaves it to `codex queue`.
    // Held in its app-server's memory first (steered into the running turn, or queued after it): on record with that
    // turn, so an Inbox that ends first gives it back, and the next delivery looks for it from that turn on.
    let held = null as string | null;
    const queuedThere = (turn: string) => {
      held = turn;
      try {
        writeWhole(join(claimDir(id, session), "queued.json"), `${JSON.stringify({ at, launched: true, turn })}\n`);
      } catch {
        // Never thrown into the host's send: an Inbox that ends now leaves it uncertain, as a call cut short.
      }
    };
    const before = handedAgain.get(key);
    const own = options.deliver ? await options.deliver(session, text, id, { ...(before !== undefined ? { again: before } : {}), queued: queuedThere }).catch((error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) })) : "queue";
    // Held and not seen in the thread: it may have gone in as its app-server ended, so the next delivery asks `again`.
    markAgain(key, own === "delivered" || own === "queue" ? null : (held ?? before ?? null));
    if (own === "delivered") {
      inFlight.delete(key);
      retryAt.delete(key);
      delivered(id, session);
      return true;
    }
    if (own === "hold") {
      // Not now, and never `codex queue`: it waits in the Inbox, looked at again when the next line lands.
      inFlight.delete(key);
      retryAt.delete(key);
      dropClaim(id, session);
      return false;
    }
    if (typeof own === "object" && "uncertain" in own) {
      // Sent, and no answer: the turn may have started. Kept claimed and uncertain, never sent again (as a timed-out `codex queue`).
      inFlight.delete(key);
      retryAt.delete(key);
      log(`the Codex launch may have delivered ${item.id} to ${session} (${own.uncertain}); it is not sent again: the agent sees it when it reads the thread.`);
      if (!claimed.has(key)) return true;
      uncertain.add(key);
      writeWhole(join(claimDir(id, session), "queued.json"), `${JSON.stringify({ at, timed_out: true })}\n`);
      return true;
    }
    if (own !== "queue") {
      inFlight.delete(key);
      dropClaim(id, session);
      retryAt.set(key, nextWakeRetry(retry, now(), RETRY_FIRST_MS, RETRY_MAX_MS));
      log(`the Codex launch could not deliver ${item.id} to ${session}: ${own.failed}. Trying again later.`);
      return false;
    }
    if (path === null) {
      // No Codex CLI that queues: the item waits for the next look.
      inFlight.delete(key);
      dropClaim(id, session);
      return false;
    }
    // `--name=value`: a value that starts with "-" would be read as a flag.
    const message = environment.platform === "win32" ? codexQueueMessage(options.commandOf(item, session), INBOX_CODEX_WINDOWS_MESSAGE_MAX_BYTES) : text;
    const run = await environment.run([path, "queue", ...(resume ? ["--resume"] : []), `--thread=${session}`, `--message=${message}`], { timeoutMs: options.queueTimeoutMs ?? INBOX_CODEX_QUEUE_TIMEOUT_MS, signal: stopping.signal });
    inFlight.delete(key);
    if (stopping.signal.aborted && run.exitCode !== 0) {
      // Stopped mid-call: it may have queued, so it stays claimed (no queued.json: uncertain after a restart).
      uncertain.add(key);
      return true;
    }
    if (run.timedOut) {
      // It may or may not have queued: kept claimed (never twice) and uncertain (never marked delivered by a turn).
      retryAt.delete(key);
      log(`codex queue ran out of time for ${item.id} (thread ${session}); it may not have gone, and is not sent again: the agent sees it when it reads the thread.`);
      if (!claimed.has(key)) return true;
      uncertain.add(key);
      writeWhole(join(claimDir(id, session), "queued.json"), `${JSON.stringify({ at, timed_out: true })}\n`);
      return true;
    }
    if (run.exitCode === 0) {
      retryAt.delete(key);
      unproven.delete(session);
      if (!claimed.has(key)) return true;
      // A failed resume still exits zero. Keep the receipt and wait for a
      // turn or a read. Never retry the enqueue or log the CLI's output.
      if (resume && !flight.taken && /message was queued, but could not resume thread/i.test(run.stderr)) {
        log(`Codex queued ${item.id} but could not resume thread ${session}. The reply stays queued.`);
      }
      options.queued?.(session, id, at);
      if (flight.taken) {
        delivered(id, session);
        return true;
      }
      const queuedId = codexQueuedId(run.stdout);
      (queued.get(session) ?? queued.set(session, new Map()).get(session)!).set(id, at);
      if (queuedId) queuedIds.set(key, queuedId);
      saveQueued(key, at);
      return true;
    }
    dropClaim(id, session);
    const said = `${run.stderr}${run.stdout}`.trim().split("\n")[0]?.slice(0, 300) ?? "";
    if (run.exitCode === 1 && UNKNOWN_THREAD.test(`${run.stderr}\n${run.stdout}`)) {
      dead.add(session);
      try {
        mkdirSync(deadDir, { recursive: true });
        writeFileSync(join(deadDir, session), `${JSON.stringify({ at: new Date(at).toISOString(), said })}\n`);
      } catch {
        // Kept in memory.
      }
      log(`Codex does not know thread ${session} (${said}); the reply waits in the Inbox for the next agent.`);
      return false;
    }
    retryAt.set(key, nextWakeRetry(retry, now(), RETRY_FIRST_MS, RETRY_MAX_MS));
    const line = `codex queue failed (exit ${run.exitCode}): ${said}`;
    if (!failuresSaid.has(line)) {
      failuresSaid.add(line);
      log(`${line}. Trying again later.`);
    }
    return false;
  };
  /** One session's items, in order (`sendInOrder`). */
  const queueAll = (path: string | null, items: readonly InboxMessage[], session: string, resume = false): Promise<void> =>
    sendInOrder(items, { retries: retryAt, waits, owed: stillOwed(store, session), keyOf: (item) => `${store.deliveryIdOf(item, session)}.${session}`, now, send: async (item) => !options.waits?.(item, session) && (await queueOne(path, item, session, resume)), stopped: () => stopping.signal.aborted });

  /**
   * An item for a thread T3 Code runs goes into the T3 thread (`options.t3`, `tryThroughT3`), never `codex queue`.
   * Only a closed T3 here says so on the reply (`t3_wait: "closed"`); one it cannot reach otherwise (no T3 command
   * here, no T3 thread found yet) is saved for the agent's next read, and the lookup is tried again. Whether it
   * went: true when it did (the next item of the thread may follow).
   */
  /** Whether a sweep waits on T3 starting again (`T3Local.onceRunning`). */
  let t3Awaited = false;
  // An item id has no dot, nor has a Codex thread id.
  const itemOfKey = (key: string) => key.slice(0, key.indexOf("."));
  const sessionOfKey = (key: string) => key.slice(key.indexOf(".") + 1);
  const t3Claims = createT3Claims(join(store.dir, INBOX_T3_CODEX_CLAIMS), now);
  const t3OwnClaims = createT3Claims(join(store.dir, INBOX_T3_CLAIMS), now);
  /** Items saved for the agent's next read while T3 cannot be reached here, or while a send that may have gone is read back. */
  const t3Saved = new Set<string>();
  /**
   * The T3 thread is a recipient of the item itself: one turn there is both rows' delivery. `waits`: the T3 wake or the
   * mod delivers it; `ours`: neither can (the thread was gone, or its Inbox is off), so this wake does, for both. A
   * hand-off between the two is two different texts (a stop notice and the words): each goes by itself (null).
   */
  const sentToThreadItself = (item: InboxMessage, session: string, thread: string): "delivered" | "waits" | "ours" | null => {
    const fresh = store.message(item.id);
    if (!fresh || !t3WakesItem(store, fresh, thread) || store.deliveryIdOf(fresh, thread) !== store.deliveryIdOf(fresh, session)) return null;
    if (store.isOwner(fresh, thread) ? fresh.delivery : fresh.tags?.some((tag) => tag.session === thread && tag.delivery)) return "delivered";
    if (!store.pendingRepliesFor(new Set([thread]), { tags: true }).get(thread)?.some((one) => one.id === item.id)) return null;
    return options.t3Delivers?.(thread, fresh) === false ? "ours" : "waits";
  };
  const sendToT3 = async (item: InboxMessage, session: string): Promise<boolean> => {
    const id = store.deliveryIdOf(item, session);
    const key = `${id}.${session}`;
    const routed = (route: T3Route["route"], reason?: string) =>
      options.route?.({ route, agent: "codex", thread: item.thread_id, reply: item.id, ...(reason ? { reason } : {}) });
    const waits = (reason: "closed" | "queued" | "removed" | null) => {
      if (id !== item.id) return;
      try {
        const before = store.message(item.id);
        const after = store.recordT3Wait(item.id, reason, session);
        if (reason === "closed" && after && after !== before) routed("waiting", reason);
      } catch {
        // Gone meanwhile.
      }
    };
    const sayOnce = (line: string) => {
      if (failuresSaid.has(line)) return;
      failuresSaid.add(line);
      log(line);
    };
    const awaitT3 = () => {
      if (t3Awaited || !options.t3) return;
      t3Awaited = true;
      options.t3.onceRunning(() => {
        t3Awaited = false;
        // Back: what waited on a retry goes now too.
        for (const one of [...retryAt.keys()]) if (t3Saved.has(one) || t3Claims.has(itemOfKey(one), sessionOfKey(one))) retryAt.delete(one);
        void sweep();
      });
    };
    // Taken out of T3's queue there: saved for the agent's next read, never sent again.
    const removed = () => {
      waits("removed");
      t3Saved.add(key);
      retryAt.delete(key);
      store.handover.giveBack(id, session);
      return true;
    };
    if (t3Claims.removed(id, session)) {
      const next = await lookForMissing({ local: options.t3, claims: t3Claims, itemId: id, session, marker: item.id, now });
      if (next !== "back") {
        removed();
        if (next !== null) retryAt.set(key, { at: next, wait: T3_QUEUE_ASK_MS, since: null });
        return true;
      }
    }
    const t3 = options.t3;
    if (!t3?.installed()) {
      // No T3 command here (none installed, Windows): nothing here can put it in. Saved, never "Open T3".
      waits(null);
      t3Saved.add(key);
      sayOnce(`T3 Code runs Codex thread ${session}, and this machine has no t3 command the Inbox can use; its replies are saved for the agent's next read.`);
      return false;
    }
    const held = t3Claims.has(id, session);
    const wasQueued = t3Claims.queued(id, session) !== null;
    // One T3 had queued is looked for in T3's state even when T3 is closed: its turn may have begun before that.
    if (!wasQueued && !t3.running()) {
      // T3 is closed: nothing to try until it runs again, looked for every few seconds.
      retryAt.delete(key);
      if (held) t3Saved.add(key);
      else waits("closed");
      awaitT3();
      return false;
    }
    const retry = retryAt.get(key);
    const later = (first: number, line: string | null, reached = true) => {
      retryAt.set(key, nextWakeRetry(retry, now(), first, RETRY_MAX_MS, reached));
      if (line) sayOnce(`${line}. Trying again later.`);
    };
    const thread = await t3.threadOfCodexThread(session);
    if (!thread) {
      // T3 runs, and its state names no thread for this one yet (it may in a moment): saved, and looked up again soon.
      waits(null);
      t3Saved.add(key);
      later(INBOX_T3_READ_BACK_AFTER_MS, `T3 Code runs Codex thread ${session}, and its T3 thread could not be found`, false);
      return false;
    }
    const itself = sentToThreadItself(item, session, thread);
    if (!held && (itself === "waits" || itself === "delivered")) {
      t3Saved.delete(key);
      waits(null);
      if (itself === "waits") {
        // Its wait counts (`since`): whatever holds the thread's own delivery holds this session's later items WAKE_HOLD_MS at most.
        retryAt.set(key, nextWakeRetry(retry, now(), T3_ITSELF_LOOK_MS, T3_ITSELF_LOOK_MS));
        return false;
      }
      retryAt.delete(key);
      delivered(id, session);
      return true;
    }
    if (!held && id === item.id && !store.handover.hand(item, session, "t3")) return false;
    const command = options.commandOf(item, session);
    const tried = await tryThroughT3({ local: t3, claims: t3Claims, itemId: id, session, t3Thread: thread, marker: command.id, text: codexQueueMessage(command), now, signal: stopping.signal, log });
    if (tried === "queued") {
      if (!wasQueued) routed("t3_send");
      t3Saved.delete(key);
      waits("queued");
      // A closed T3 starts no turn: looked at once more for one that began before it closed, then when it runs again.
      const wait = t3.running() ? T3_ITSELF_LOOK_MS : RETRY_MAX_MS;
      if (wait === RETRY_MAX_MS) awaitT3();
      retryAt.set(key, { at: now() + wait, wait, since: retry?.since ?? now() });
      return true;
    }
    if (tried === "removed") return removed();
    if (tried === "delivered") {
      t3Saved.delete(key);
      retryAt.delete(key);
      waits(null);
      // The thread's own row first, the claim last: an Inbox that ends in between reads the thread back, and never sends again.
      if (itself === "ours" || itself === "waits") {
        try {
          store.recordDelivery(id, { host: INBOX_T3_HOST, session: thread });
        } catch {
          // Gone, or no longer the thread's.
        }
      }
      delivered(id, session);
      t3Claims.drop(id, session);
      if (!wasQueued) routed("t3_send");
      return true;
    }
    if (tried === "checking") {
      // It may have gone: kept, saved in the window, and the T3 thread read back on the next try.
      t3Saved.add(key);
      waits(null);
      later(INBOX_T3_READ_BACK_AFTER_MS, null);
      if (!t3.running()) awaitT3();
      return false;
    }
    t3Saved.delete(key);
    store.handover.giveBack(id, session);
    if (tried === "gone") {
      retryAt.delete(key);
      waits(null);
      dead.add(session);
      log(`T3 no longer has thread ${thread}; the reply waits in the Inbox for the next agent.`);
      return false;
    }
    if (tried === "closed") {
      waits("closed");
      awaitT3();
      return false;
    }
    waits(null);
    later(RETRY_FIRST_MS, `T3 did not take ${item.id} for thread ${thread}`);
    return false;
  };
  /** What `codex queue` took for a thread T3 runs (before the Inbox knew) no turn T3 shows will take: saved, not handed. */
  const releaseQueued = (session: string) => {
    for (const itemId of [...(queued.get(session)?.keys() ?? [])]) {
      queued.get(session)?.delete(itemId);
      store.handover.giveBack(itemId, session);
      uncertain.add(`${itemId}.${session}`);
      try {
        writeWhole(join(claimDir(itemId, session), "queued.json"), `${JSON.stringify({ at: now(), uncertain: true })}\n`);
      } catch {
        // Kept in memory.
      }
    }
  };

  let sweeping: Promise<void> | null = null;
  let again = false;
  /** The launched sessions being handed their items now; true: one more look when that is done. */
  const chains = new Map<string, boolean>();
  const sweepOnce = async (): Promise<void> => {
    const sessions = knownSessions();
    if (sessions.size === 0 && claimed.size === 0) return;
    // A launched session's item went to its host, not to `codex queue`.
    for (const key of [...cut.keys()]) if (options.launched?.(sessionOfKey(key)) === true) cut.delete(key);
    const asking = new Set([...cut.keys()].map(sessionOfKey));
    // One pass over the messages, bucketed by recipient (dead sessions included, for their claims).
    const pending = store.pendingRepliesFor(sessions, { tags: true });
    const pendingKeys = new Set<string>();
    let work: { item: InboxMessage; session: string }[] = [];
    for (const [session, items] of pending) {
      // Only a Codex thread id is ever handed on: never a launch's placeholder (`launch:<id>`) before its thread exists.
      if (!isCodexThreadId(session)) continue;
      for (const item of items) {
        if (!wakesItem(item, session) || options.skip?.(item, session)) continue;
        const key = `${store.deliveryIdOf(item, session)}.${session}`;
        pendingKeys.add(key);
        if (options.hold?.(session)) {
          retryAt.delete(key);
          continue;
        }
        if (dead.has(session) || claimed.has(key) || asking.has(session)) continue;
        work.push({ item, session });
      }
    }
    // A claim whose item no longer waits (delivered, read, deleted) is done with; one in flight or transiently hidden is kept.
    for (const key of [...claimed]) {
      if (pendingKeys.has(key) || inFlight.has(key)) continue;
      const dot = key.indexOf(".");
      const itemId = key.slice(0, dot);
      const session = key.slice(dot + 1);
      if (ghostTagUnsettled(store, itemId, session)) continue;
      // Read whole by the thread: kept until Codex's record of that read says whether the queued copy goes.
      if (wholeReads.has(key)) continue;
      dropClaim(itemId, session);
    }
    for (const key of [...retryAt.keys()]) if (!pendingKeys.has(key)) retryAt.delete(key);
    waits.keep(pendingKeys);
    for (const key of [...handedAgain.keys()]) if (!pendingKeys.has(key) && !claimed.has(key)) markAgain(key, null);
    for (const key of [...t3Saved]) if (!pendingKeys.has(key)) t3Saved.delete(key);
    for (const key of t3Claims.keys()) {
      if (pendingKeys.has(key) || ghostTagUnsettled(store, itemOfKey(key), sessionOfKey(key))) continue;
      const [id, session] = [itemOfKey(key), sessionOfKey(key)];
      if (t3Claims.queued(id, session) && !settleQueued(store, id, session, INBOX_CODEX_HOST)) continue;
      // Read by the Codex before its send was read back, and the thread's own row still owed: the T3 wake reads that send back.
      const thread = t3Claims.threadOf(id, session);
      const item = thread ? store.message(id) : null;
      if (item && ["ours", "waits"].includes(sentToThreadItself(item, session, thread!) ?? "")) t3OwnClaims.make(id, thread!, thread!);
      t3Claims.drop(id, session);
    }
    // A thread T3 Code runs goes into its T3 thread: T3 runs a turn it did not start out of sight.
    const t3Owned = new Set<string>();
    for (const session of new Set([...work.map((one) => one.session), ...queued.keys()])) {
      if (options.launched?.(session) !== true && (await ownedByT3(session))) t3Owned.add(session);
    }
    for (const session of t3Owned) releaseQueued(session);
    if (t3Owned.size > 0) {
      for (const session of t3Owned) {
        if (stopping.signal.aborted) return;
        await sendInOrder(work.filter((one) => one.session === session).map((one) => one.item), {
          session: true,
          retries: retryAt, waits, owed: stillOwed(store, session),
          keyOf: (item) => `${store.deliveryIdOf(item, session)}.${session}`,
          now,
          send: (item) => sendToT3(item, session),
          stopped: () => stopping.signal.aborted,
          early: (item) => t3Claims.queued(store.deliveryIdOf(item, session), session) !== null || !t3Claims.has(store.deliveryIdOf(item, session), session),
        });
      }
      work = work.filter((one) => !t3Owned.has(one.session));
    }
    if (work.length > 0) {
      // A launched session's host needs no CLI that queues; without one, only those items can go.
      const found = await cli();
      const sendable = found ? work : options.deliver ? work.filter((one) => options.launched?.(one.session) === true) : [];
      if (sendable.length > 0) {
        // A launched session's host may take long over a turn (its code goes to boat first, or its machine wakes): each has
        // a chain of its own, in order, and no session waits for another's. The rest go through one CLI, one by one.
        const own = new Map<string, InboxMessage[]>();
        const shared = new Map<string, InboxMessage[]>();
        for (const { item, session } of sendable) {
          const chain = options.deliver && options.launched?.(session) === true ? own : shared;
          chain.set(session, [...(chain.get(session) ?? []), item]);
        }
        for (const [session, items] of own) {
          if (chains.has(session)) {
            chains.set(session, true);
            continue;
          }
          chains.set(session, false);
          void queueAll(found?.path ?? null, items, session)
            .catch((error: unknown) => log(`the Codex wake could not hand ${session} its turn: ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => {
              // Something came for it meanwhile: looked at now that its turn to be handed it has come.
              const more = chains.get(session);
              chains.delete(session);
              scheduleRetry();
              if (more) void sweep();
            });
        }
        // Queue predates --resume. Check once per CLI discovery, before any
        // claim. Look again after the probe: the thread may have read the
        // reply meanwhile. Never retry a send to discover an option.
        if (shared.size > 0 && found && cliAnswer?.cli === found && cliAnswer.resume === undefined) {
          cliAnswer.resume = await environment.run([found.path, "help", "queue"], { timeoutMs: 5_000, outputCap: 64 * 1024, signal: stopping.signal })
            .then((run) => run.exitCode === 0 && !run.timedOut && /^\s*--resume(?:\s|$)/m.test(run.stdout))
            .catch(() => false);
          again = true;
          return;
        }
        // Read once: the answer may be looked up anew while these go out one by one.
        const resume = cliAnswer?.resume;
        for (const [session, items] of shared) {
          if (stopping.signal.aborted) return;
          await queueAll(found?.path ?? null, items, session, resume);
        }
      }
    }
    scheduleRetry();
  };
  const cutWaitUntil = Date.now() + (options.cutWaitMs ?? INBOX_CODEX_CUT_WAIT_MS);
  let cutTimer: ReturnType<typeof setTimeout> | null = null;
  const leaveLost = (key: string, at: number) => {
    cut.delete(key);
    lost.add(key);
    store.handover.giveBack(itemOfKey(key), sessionOfKey(key));
    try {
      writeWhole(join(dir, key, "queued.json"), `${JSON.stringify({ at, uncertain: true, lost: true })}\n`);
    } catch {
      // Kept in memory.
    }
  };
  const cutOverdue = () => Date.now() >= cutWaitUntil || environment.platform === "win32";
  /** Asks Codex about one claim left mid-call: it went, it did not (sent now), or nobody can say (`lost`). */
  const settleOne = async (key: string, one: { since: number; no: number }): Promise<void> => {
    const [itemId, session] = [itemOfKey(key), sessionOfKey(key)];
    const found = await cli();
    const { signal } = stopping;
    const codex: CodexHas = found && agentHomeAllowed(environment)
      ? await codexHasItem({ environment, cli: found.path, thread: session, itemId, since: one.since, files: () => findRollouts(codexHome(environment), session), signal }).catch(() => ({ has: "unknown" as const }))
      : { has: "unknown" };
    // Read, moved or launched meanwhile.
    if (signal.aborted || cut.get(key) !== one) return;
    one.no = codex.has === "no" ? one.no + 1 : 0;
    if (codex.has === "queued") {
      cut.delete(key);
      uncertain.delete(key);
      (queued.get(session) ?? queued.set(session, new Map()).get(session)!).set(itemId, one.since);
      if (codex.id) queuedIds.set(key, codex.id);
      saveQueued(key, one.since);
      options.queued?.(session, itemId, one.since);
      log(`Codex holds ${itemId} for thread ${session} in its queue: the call the Inbox's end cut short had gone.`);
    } else if (codex.has === "taken") {
      log(`the Codex thread ${session} has ${itemId}: the call the Inbox's end cut short had gone.`);
      delivered(itemId, session);
    } else if (one.no >= 2) {
      const later = store.laterFor(itemId, session);
      // A later one not settled yet: known first.
      if (later.some(({ id }) => cut.has(`${id}.${session}`))) return;
      if (later.some(({ id, had }) => had || claimed.has(`${id}.${session}`))) {
        log(`Codex never got ${itemId} for thread ${session} (the Inbox ended first), and a later reply went before it; it is not sent now.`);
        leaveLost(key, one.since);
        return;
      }
      log(`Codex never got ${itemId} for thread ${session} (the Inbox ended first); it is sent now.`);
      dropClaim(itemId, session);
    } else if (codex.has === "unknown" && cutOverdue()) {
      log(`nobody can say whether Codex got ${itemId} for thread ${session} (the Inbox ended mid-call); it is not sent again.`);
      leaveLost(key, one.since);
    }
  };
  /** Every claim left mid-call, until none is left: one that fails holds up no other, and is `lost` once its time is over. */
  const settleCut = async (): Promise<void> => {
    const failed = (what: string, error: unknown) => log(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
    for (const [key, one] of [...cut]) {
      try {
        await settleOne(key, one);
      } catch (error) {
        failed(`settling the cut-short ${itemOfKey(key)} for thread ${sessionOfKey(key)}`, error);
        if (cut.get(key) === one && cutOverdue()) leaveLost(key, one.since);
      }
      if (stopping.signal.aborted) return;
    }
    await sweep().catch((error: unknown) => failed("the Codex wake's look", error));
    if (cut.size === 0 || stopping.signal.aborted) return;
    cutTimer = setTimeout(() => void settleCut(), options.cutLookMs ?? INBOX_CODEX_CUT_LOOK_MS);
  };
  /** A claim's queued.json: when it was queued, Codex's id for it, and a whole read waiting for its proof. */
  const saveQueued = (key: string, at: number) => {
    const read = wholeReads.get(key);
    const queuedId = queuedIds.get(key);
    try {
      writeWhole(join(dir, key, "queued.json"), `${JSON.stringify({ at, ...(queuedId ? { queued_id: queuedId } : {}), ...(read ? { whole_read: read } : {}) })}\n`);
    } catch {
      // Dropped meanwhile.
    }
  };
  /** Each thread's rollout, once found; a thread with none found, until when it is not looked for again. */
  const rollouts = new Map<string, string>();
  const noRollout = new Map<string, number>();
  const findRollouts = options.rolloutFiles ?? codexRolloutFiles;
  const rolloutShows = options.rolloutShows ?? codexRolloutShows;
  /** A walk under way, so two looks for one thread make one walk. */
  const walking = new Map<string, Promise<string | null>>();
  const rolloutFileOf = (session: string): Promise<string | null> => {
    const known = rollouts.get(session);
    if (known) return Promise.resolve(known);
    if ((noRollout.get(session) ?? 0) > now()) return Promise.resolve(null);
    const under = walking.get(session);
    if (under) return under;
    const walk = (async () => {
      for await (const file of findRollouts(codexHome(environment), session)) {
        rollouts.set(session, file);
        noRollout.delete(session);
        return file;
      }
      noRollout.set(session, now() + NO_ROLLOUT_MS);
      return null;
    })().finally(() => walking.delete(session));
    walking.set(session, walk);
    return walk;
  };
  const noteWholeRead = (session: string, ids: readonly string[], meta: unknown, answer: ToolResult) => {
    const call = codexCallIdOf(meta);
    if (!call || !codexAnswerFits(answer)) return;
    const known = rollouts.get(session);
    // The answer is not in the rollout yet (it is still being made): only what Codex writes from here on is read. A
    // rollout not known yet is looked at from near its end (-1, codexRolloutShows), never from its start.
    let from = -1;
    try {
      if (known) from = statSync(known).size;
      else void rolloutFileOf(session);
    } catch {
      rollouts.delete(session);
    }
    for (const id of ids) {
      const key = `${id}.${session}`;
      if (!claimed.has(key) || uncertain.has(key) || wholeReads.has(key)) continue;
      wholeReads.set(key, { call, at: now(), from, until: now() + INBOX_CODEX_WHOLE_READ_WAIT_MS });
      const at = queued.get(session)?.get(id);
      if (at !== undefined) saveQueued(key, at);
    }
    // A new read is looked for at the first pace again.
    misses = 0;
    if (proofTimer) clearTimeout(proofTimer);
    proofTimer = null;
    scheduleProof();
  };
  /** Whether Codex's record of the read holds its answer; if so the queued copy is taken out. */
  const proveOne = async (key: string, read: WholeRead, queuedId: string): Promise<boolean> => {
    const dot = key.indexOf(".");
    const itemId = key.slice(0, dot);
    const session = key.slice(dot + 1);
    const file = await rolloutFileOf(session);
    if (!file || stopping.signal.aborted) return false;
    const seen = await rolloutShows(file, read.from, read.call, itemId);
    // Moved or removed: found again on the next look; until then nothing is taken out.
    if (seen.gone) rollouts.delete(session);
    read.from = seen.next;
    if (!seen.shown) return false;
    await unqueue(session, queuedId, itemId);
    return true;
  };
  /** One look for every waiting read; whether any read ended (proved, or its wait over). */
  let proving: Promise<boolean> | null = null;
  const prove = (): Promise<boolean> =>
    (proving ??= (async () => {
      let ended = false;
      for (const [key, read] of [...wholeReads]) {
        if (wholeReads.get(key) !== read) continue;
        const over = now() >= read.until;
        const queuedId = queuedIds.get(key);
        if (!over && (!queuedId || !(await proveOne(key, read, queuedId)))) continue;
        if (wholeReads.get(key) !== read) continue;
        // No record of the read in time: never taken out, the copy runs as its turn.
        if (over) log(`the Codex thread ${sessionOfKey(key)} read ${itemOfKey(key)} whole, but Codex's record of that read was not found in time; its queued copy stays.`);
        wholeReads.delete(key);
        ended = true;
        const at = queued.get(sessionOfKey(key))?.get(itemOfKey(key));
        if (at !== undefined) saveQueued(key, at);
      }
      return ended;
    })().finally(() => {
      proving = null;
    }));
  const lookMs = options.wholeReadLookMs ?? INBOX_CODEX_WHOLE_READ_LOOK_MS;
  /** Looks in a row that found nothing: each doubles the wait before the next, up to 15 times the first. */
  let misses = 0;
  let proofTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleProof = () => {
    if (proofTimer || wholeReads.size === 0 || stopping.signal.aborted) return;
    proofTimer = setTimeout(() => {
      proofTimer = null;
      void prove().then((ended) => {
        misses = ended ? 0 : misses + 1;
        // A claim waits on the sweep only when a read ended.
        if (ended) void sweep();
        scheduleProof();
      });
    }, Math.min(lookMs * 2 ** misses, lookMs * 15));
  };
  const unqueue = async (session: string, queuedId: string, itemId: string): Promise<void> => {
    const found = await cli();
    if (!found || stopping.signal.aborted) return;
    const taken = await codexUnqueue(environment, found.path, session, queuedId, stopping.signal).catch(() => "failed" as const);
    const said = {
      deleted: "its queued copy was taken out of Codex's queue",
      gone: "Codex no longer held its queued copy (it had started it)",
      unsupported: "this Codex cannot take an item out of its queue (no thread/queue/delete); the copy stays",
      failed: "Codex did not answer the removal; the copy stays",
    }[taken];
    log(`the Codex thread ${session} had ${itemId} whole from its own read; ${said}.`);
  };
  const sweep = (): Promise<void> => {
    if (stopping.signal.aborted) return Promise.resolve();
    scheduleProof();
    if (sweeping) {
      again = true;
      return sweeping;
    }
    sweeping = (async () => {
      try {
        do {
          again = false;
          await sweepOnce();
        } while (again && !stopping.signal.aborted);
      } catch (error) {
        log(`the Codex wake could not run: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  };

  // A person's item, or a Codex message that wakes, is looked at at once (one pass, after the line lands).
  let sweepQueued = false;
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message") return;
    const message = line.record as InboxMessage;
    // An agent's words in a ghost thread (Swarm) are looked at as a person's tags are.
    if (message.author.kind === "agent" && !store.isGhostSay(message)) {
      // A Codex message that wakes: also a moment to look again (a reply that waited for a Codex CLI to appear).
      if (message.wakes !== true || message.author.host !== INBOX_CODEX_HOST || !message.author.session) return;
      knownSessions().add(message.author.session);
      wokeSessions().add(message.author.session);
    } else {
      if (message.to?.host === INBOX_CODEX_HOST) knownSessions().add(message.to.session);
      for (const tag of message.tags ?? []) if (tag.host === INBOX_CODEX_HOST && tag.wakes) knownSessions().add(tag.session);
    }
    if (knownSessions().size === 0 || sweepQueued) return;
    sweepQueued = true;
    setTimeout(() => {
      sweepQueued = false;
      syncSection("timer:codex-wake", () => void sweep());
    }, 0);
  });
  // The first look: items left from before a restart. The CLI is probed only when something waits. After the caller has
  // its wake: the look's first part runs at once and reaches its callbacks, which may name the wake (the Inbox's do).
  const firstLook = setTimeout(() => void sweep().catch((error: unknown) => log(`the Codex wake's first look failed: ${error instanceof Error ? error.message : String(error)}`)).then(() => (cut.size > 0 ? settleCut() : undefined)), 0);

  const noteToolCall = (session: string, turnStartedAt: number | null) => {
    if (!isCodexThreadId(session)) return;
    if (dead.delete(session)) {
      rmSync(join(deadDir, session), { force: true });
      if (turnStartedAt === null) unproven.add(session);
      void sweep();
    }
    // A command its shell runs names no turn, so a reply stays queued; a Tidy wake counts, or a script's writes would never count as tidied.
    if (turnStartedAt === null) {
      for (const itemId of [...(queued.get(session)?.keys() ?? [])]) if (store.message(itemId)?.tidy) delivered(itemId, session);
      return;
    }
    unproven.delete(session);
    for (const flight of inFlight.values()) if (flight.session === session && flight.at < turnStartedAt) flight.taken = true;
    // A turn after a whole read: one last look for its proof, then the claim goes as for any delivery.
    for (const [key, read] of [...wholeReads]) {
      const queuedId = queuedIds.get(key);
      if (!key.endsWith(`.${session}`) || read.at >= turnStartedAt) continue;
      wholeReads.delete(key);
      if (queuedId) void proveOne(key, read, queuedId).then(() => sweep());
    }
    const items = queued.get(session);
    if (!items) return;
    for (const [itemId, at] of [...items]) if (at < turnStartedAt) delivered(itemId, session);
  };

  return {
    cli,
    // A read past the answer's few minutes looks again in the background (one probe for every reader), so a CLI
    // removed since stops listing its threads by the next read after that look.
    knownCli: () => {
      if (cliAnswer) void cli();
      return cliAnswer?.cli ?? null;
    },
    wakes: async (host, session, meta) => {
      if (host !== INBOX_CODEX_HOST || !isCodexThreadId(session)) return false;
      // One this Inbox launched is handed its items by its host, on this computer or on boat: no Codex CLI here is needed.
      if (options.deliver && options.launched?.(session) === true) return true;
      // A thread T3 Code runs wakes through its T3 thread, never `codex queue`.
      const throughT3 = async () => options.t3?.installed() === true && (await options.t3.threadOfCodexThread(session)) !== null;
      if (codexCallWakes(meta, session)) return (await ownedByT3(session)) ? throughT3() : (await cli()) !== null;
      // A command its shell runs (`plannotator inbox call`): a thread that woke before, or one its rollout says keeps running.
      if (codexThreadOfCall(meta) !== null || dead.has(session) || unproven.has(session)) return false;
      if (await ownedByT3(session)) return throughT3();
      if (wokeSessions().has(session)) return (await cli()) !== null;
      // The rollout is read only when a Codex CLI could queue for it.
      return (await cli()) !== null && (await rolloutKeepsRunning(session));
    },
    wakesNow: async (session) => {
      if (!isCodexThreadId(session)) return null;
      if (options.deliver && options.launched?.(session) === true) return true;
      // T3 Code answers for its own threads, and may only be closed.
      if (await ownedByT3(session)) return null;
      if (dead.has(session) || (await cli()) === null) return false;
      return wokeSessions().has(session) || ((await rolloutOf(session))?.keepsRunning ?? null);
    },
    status: (session) => (!knownSessions().has(session) ? null : dead.has(session) ? "dead" : "alive"),
    ownedByT3,
    uncertain: (session, itemId) => uncertain.has(`${itemId}.${session}`) || t3Saved.has(`${itemId}.${session}`),
    uncertainItems: (session) => [...new Set([...uncertain, ...t3Saved])].filter((key) => key.endsWith(`.${session}`)).map((key) => key.slice(0, key.indexOf("."))),
    lost: (session, itemId) => lost.has(`${itemId}.${session}`),
    noteToolCall,
    noteWholeRead,
    startedAgain: (session) => {
      for (const key of [...retryAt.keys()]) if (key.endsWith(`.${session}`)) retryAt.delete(key);
    },
    sweep,
    stop: () => {
      stopping.abort();
      clearTimeout(firstLook);
      if (proofTimer) clearTimeout(proofTimer);
      if (cutTimer) clearTimeout(cutTimer);
      if (retryTimer) clearTimeout(retryTimer);
      unsubscribe();
    },
  };
}
