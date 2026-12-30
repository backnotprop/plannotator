/**
 * The Agent Client Protocol host shared by every agent the Inbox starts over ACP (JSON-RPC 2.0, one message per line,
 * over stdio): Mistral Vibe (inbox-launch-vibe.ts, `vibe-acp`), Google Antigravity (inbox-launch-antigravity.ts,
 * `agy acp`), Meta's Muse Code (inbox-launch-muse.ts, `muse acp`) and xAI's Grok Build (inbox-launch-grok.ts, `grok agent stdio`). What differs between them (the program, its env, its MCP entry, its words, its approvals) is the agent's
 * `AcpAgentSpec`; the rest is here, once.
 *
 * Codex's pattern (inbox-launch-codex.ts): the Inbox owns the process. One process per launched session, in its
 * folder, with the person's own login env through the launch filter. **A launched session runs only while the Inbox
 * runs**: Stop, Delete and an Inbox exit end the process (the agent saves the session as it goes), and a reply starts
 * a new process that `session/load`s it before the reply goes in. A turn an Inbox exit cut short is loaded again by
 * the next Inbox and told to go on, once (inbox-launch-acp-cut.ts).
 *
 * - Start: `initialize`, `session/new { cwd, mcpServers }`. No first turn: the engine moves the root to the session,
 *   and the agent's wake (inbox-vibe-wake.ts) hands it over.
 * - Identity: the agent's MCP servers are not told which session they serve, so every `session/new` and
 *   `session/load` passes Plannotator's own Inbox MCP server (named as the person's `plannotator-inbox` entry) with
 *   the Inbox's id for the session (`session`, a UUID) in its env, while the agent's own id is the launch's
 *   `session_ref`. What the agent does with the passed entry is its own: Vibe runs it; the real agy (1.5.26) runs
 *   both the person's own `plannotator-inbox` entry and the passed one (the second named `plannotator-inbox_<suffix>`).
 *   So a spec may also put the identity in the process's own env (`spawnEnv`'s `identity`, on every process: a
 *   resume's too), which MCP servers the agent starts from its own config inherit when it passes its env on.
 * - Turns: the wake's text goes in as `session/prompt`, which answers when the turn ends. One prompt at a time: a
 *   delivery during a turn waits for it to end before it counts as delivered, so a Stop, a hand-off or an exit
 *   meanwhile leaves the item waiting in the Inbox, never recorded as delivered and dropped.
 * - Send now (`how.now`), only for an agent whose spec says `steers` (Antigravity): a second `session/prompt` goes into
 *   the running turn. agy 1.5.30, seen: the first prompt is answered `end_turn` at once and the work goes on under the
 *   second, so a turn is over only when every prompt of it is answered (`turn.prompts`). That first answer is also the
 *   only sign it took the second: until it comes the item is not delivered, and a process that ends first never took
 *   it. Never while an approval is
 *   open (what agy does with it then was not seen). An agent that refuses the second prompt is not asked again on that
 *   process, and the item waits for the turn's end.
 * - Stop: `session/cancel` while a turn runs (its open approvals answered cancelled, 5 s at most), `session/close`
 *   when the agent has it (`closeSession`), then stdin closes (SIGTERM after 5 s).
 * - Approvals come to the thread's permission card (the spec's `permissions`), but for the Inbox's own tools and a
 *   launch with full permissions, allowed at once. Other agent requests (file and terminal access, which this client
 *   never offers) are refused.
 * - Full permissions: on when Settings → Agents' switch is (`startOf`). An agent with a flag for it gets the flag on
 *   argv (start and resume); one that refuses the flag is started again without it and stays recorded full, so the
 *   host answers its approvals `allow_once` itself, as for an agent with no such flag (Vibe).
 * - A turn that fails (an error answer to `session/prompt`, a refusal or a token limit) answers nothing through the
 *   Inbox, so the host posts the agent's own words as one note in the thread.
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { inboxLaunchFullPermissions } from "@plannotator/core/inbox-permission";
import type { InboxLaunchAgent, InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { closeChildInput, writeToChild, type ChildInput } from "./child-input";
import { acpRememberCall, acpTrackOpen } from "./inbox-launch-acp-call";
import { acpTurnProcessGone, clearAcpTurn, markAcpTurn, takeAcpTurn, type AcpTurnRecord } from "./inbox-launch-acp-cut";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { findLaunchCli } from "./inbox-launch-cli-lookup";
import type { LaunchEnv } from "./inbox-launch-env";
import { postTurnWords } from "./inbox-turn-words";
import { launchSettingStartOf, launchTurnErrorNote, writeLaunchNote, type LaunchHostDelivery, type LaunchTurnText, type LaunchHost, type LaunchHostContext, type LaunchHostPermissions, type LaunchHostResult, type LaunchLive, type LaunchPermissionContext, type LaunchTurnError } from "./inbox-launch-host";
import { killLaunchChild, launchCliArgv } from "./inbox-launch-windows-cli";

/** How long a new process may take to answer `initialize`, and each start step after it. */
const READY_MS = 30_000;
/** One request's answer (a turn's own work comes as notifications). */
const REQUEST_MS = 30_000;
/** After `session/cancel`, how long Stop waits for the turn to end. */
const INTERRUPT_MS = 5_000;
/** How long Stop waits for the process to end after its stdin closed, before it signals it. */
const STOP_MS = 5_000;
/** The longest line the agent may write: past it, the process is ended. */
const LINE_MAX = 64 * 1024 * 1024;
/** Tool calls kept per process for the approval that may follow. */
const TOOL_CALLS_KEPT = 50;

/** ACP's permission request, answered on the thread's card. */
export const ACP_PERMISSION_REQUEST = "session/request_permission";

const CLIENT_INFO = { name: "plannotator", title: "Plannotator", version: "1.0.0" };
export const ACP_INITIALIZE = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: CLIENT_INFO };

/** The thread's note on a turn a restart cut off, once the pickup's outcome is known: `after` says what came of it. */
export const acpCutNote = (name: string, after = "It goes on where it left off.") => `${name} stopped when the Inbox restarted.${after ? ` ${after}` : ""}`;

/** A cause as the line shows it after "<name> didn't start.": one line, ending in a period. */
export function acpCause(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return !line ? "" : /[.!?]$/.test(line) ? line : `${line}.`;
}

export type AcpRpc = Record<string, any>;
/** Why the Inbox ended a process (null on the process: it ended on its own). */
export type AcpEnding = "stop" | "handoff" | "restart" | "close";

export class AcpRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    readonly timedOut = false,
  ) {
    super(message);
  }
}

/** The tool call an approval is for, as the agent sent it (later `tool_call_update`s merged in). */
export interface AcpToolCall {
  toolCallId: string;
  title?: unknown;
  kind?: unknown;
  rawInput?: unknown;
  locations?: unknown;
  _meta?: { tool_name?: unknown };
}

/** The process an approval came on (what a permission transport may read of it). */
export interface AcpTarget {
  readonly ref: string;
  readonly launchId: string;
  readonly exited: boolean;
  /** New for each process, so for each `session/load`: an approval's key never meets an earlier process's. */
  readonly nonce: string;
}

export interface AcpProcess extends AcpTarget {
  launchId: string;
  /** The Inbox's id for the session (the MCP server's session variable). */
  session: string;
  /** The agent's own session id; empty until `session/new` answered. */
  ref: string;
  cwd: string;
  proc: ReturnType<typeof Bun.spawn>;
  /** When the process was spawned (ms): with its pid, the process a later Inbox waits for (inbox-launch-acp-cut.ts). */
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  ending: AcpEnding | null;
  /** The session is loaded on this process (made or loaded): turns may go in. */
  ready: boolean;
  /** Stop sends `session/close` on this process (`closeSession`, read at `initialize`). */
  closes?: boolean;
  /**
   * The turn running now (or held for the caller `takeTurn` just woke: no prompt yet), since when (ms); its prompts not
   * answered yet, and the newest one, whose answer is the turn's.
   */
  turn: { since: number; prompts: Set<string>; latest: string | null; steered?: () => void } | null;
  /** It refused a prompt during a turn: Send now is not offered on this process again. */
  refusedSteer?: true;
  /** The running turn's words since its last tool call: its answer when it ends well. */
  words?: string;
  /** The last turn's error, refusal or limit (its note is in the thread): null once a turn starts or one ends well. */
  failed?: LaunchTurnError | null;
  /** When the agent last sent a `session/update` for its session (ms): `LaunchLive.lastOutputAt`. */
  outputAt?: number;
  /** Callers waiting for the turn to end, in order: each is told whether it holds the next turn. */
  waiting: ((ok: boolean) => void)[];
  waiters: Map<string, { resolve: (result: AcpRpc) => void; reject: (error: Error) => void }>;
  toolCalls: Map<string, AcpToolCall>;
  /** This turn's tool calls that started and have not completed or failed: `LaunchLive.callOpen`. */
  openCalls: Set<string>;
  stderr: string;
  ended: Promise<number>;
}

/** The permission transport an agent's spec makes (inbox-launch-vibe-permission.ts's shape). */
export type AcpPermissions = LaunchHostPermissions & {
  asked(target: AcpTarget, id: number | string, params: Record<string, any>, call: AcpToolCall | undefined, cwd: string): void;
  turnEnded(ref: string): void;
  processEnded(target: AcpTarget): void;
  /** Whether an approval of the session waits for the person. */
  waiting(ref: string): boolean;
};

/** What makes one agent of the ACP host: everything that is not the protocol. */
export interface AcpAgentSpec {
  agent: InboxLaunchAgent;
  /** How the person reads it ("Vibe", "Antigravity"): the line, notes, refusals. */
  name: string;
  /** The program, as the start log names it (`vibe-acp`, `agy`). */
  program: string;
  /** The key prefix of its notes (`vibe-stop-…`, `vibe-error-…`). */
  notePrefix: string;
  shellNames: readonly string[];
  /** The program's absolute path on `env`'s PATH (never in `folder`), or null. */
  find(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null;
  /** The argv that runs the ACP server; `full`: the launch was started with full permissions (`full_permissions`). */
  argv(path: string, full: boolean): string[];
  /**
   * For an agent whose full permissions are a flag on argv: whether a process started with it that ended before it
   * answered `initialize` refused the flag (an older agent, by its stderr). It is then started again once without it.
   */
  fullFlagRefused?(stderr: string): boolean;
  /**
   * For an agent whose refusals come on stderr before `initialize` (Muse Code's ACP switched off, a Muse with no
   * `acp`): the run line's words for a process that ended before it answered, by its stderr, or null for its own words.
   */
  exitedEarly?(stderr: string): string | null;
  /**
   * The process env: the login env through the launch filter, and the picked model. `identity`: the Inbox's id for
   * the session this process runs and the Inbox's data dir, for an agent whose own MCP servers must find them there.
   */
  spawnEnv(login: Readonly<LaunchEnv>, model: string | undefined, identity: { session: string; dataDir: string }): LaunchEnv;
  /**
   * For an agent that takes the pick on the session (Antigravity): once `session/new` or `session/load` answered, set
   * the launch's model and effort through `set` (`session/set_config_option`). Its answer is the start log's line.
   */
  choose?(answer: AcpRpc, launch: Pick<InboxLaunchRecord, "model" | "effort">, set: (configId: string, value: string) => Promise<AcpRpc>): Promise<string | null>;
  /** The Inbox MCP server a session runs, named for `session`. */
  mcpServer(selfCommand: readonly string[], session: string, dataDir: string): unknown;
  /** `initialize`'s answer: words for the run line when the agent can't be used (too old), or null. */
  initialized?(result: AcpRpc): string | null;
  /**
   * For an agent whose docs call `authenticate` after `initialize` (Grok Build): its params, by `initialize`'s
   * `authMethods` and the process env; words for the run line when none fits (signed out); null to skip it.
   */
  authenticate?(initialized: AcpRpc, env: Readonly<LaunchEnv>): Record<string, unknown> | string | null;
  /**
   * For an agent whose `session/load` its docs do not state (Grok Build): the run line's words when `initialize` does
   * not advertise `loadSession`, so a reply after a stop fails there instead of calling `session/load`.
   */
  cannotLoad?: string;
  /** A start step's error: the run line's words for it, or null for the agent's own words. */
  startFailure(code: number | null, message: string): string | null;
  /** For an agent that reports signing out only at its first turn (Devin CLI): the run line's words for a turn's error, or null. */
  promptFailure?(code: number | null, message: string): string | null;
  /** Whether a prompt sent during a turn goes into that turn (Send now). Absent: it waits for the turn to end. */
  steers?: boolean;
  /** Whether Stop sends `session/close` (once the session is ready); a function: by `initialize`'s answer. */
  closeSession: boolean | ((initialized: AcpRpc) => boolean);
  /** A turn's stop reason the person should hear about, or null. */
  stopNote(stopReason: unknown): string | null;
  /** A notification for the session that is not a tool call (a title it gave itself). */
  onUpdate?(p: AcpProcess, update: AcpRpc): void;
  /** Copy attach command; Open in Terminal while process `pid` runs; Open in Terminal before there is a session. */
  attachCommand(folder: string, ref: string, platform: NodeJS.Platform): string;
  handoffCommand(folder: string, ref: string, pid: number, platform: NodeJS.Platform): string;
  freshCommand(folder: string, platform: NodeJS.Platform): string;
  /** The words after "<name> stopped.": it ended on its own, it went to Terminal, this Inbox never ran it. */
  stopped: { itself(code: number | null): string; handoff: string; restarted: string };
  /** Its approvals on the thread's card, answered on the process that asked. */
  permissions(context: LaunchPermissionContext & { respond: (target: AcpTarget, id: number | string, result: unknown) => boolean; followUp: (target: AcpTarget, text: string) => void }): AcpPermissions;
}

/** A restart under way (`resume`): what cancelled it, and when it is over. */
interface AcpSpawning {
  cancel: "stop" | "handoff" | null;
  done: Promise<void>;
}

/** One agent over ACP as a `LaunchHost`, but for `available` (and `choices`), which its own file adds. */
export function createAcpLaunchHost(ctx: LaunchHostContext, spec: AcpAgentSpec, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}) {
  const readyMs = options.readyMs ?? READY_MS;
  const requestMs = options.requestMs ?? REQUEST_MS;
  const interruptMs = options.interruptMs ?? INTERRUPT_MS;
  const { name, program } = spec;
  const programIn = (e: Awaited<ReturnType<LaunchHostContext["environment"]>>, folder?: string): string | null => spec.find(e.platform, e.env, folder);

  /** The running (or last) process of each session, by the agent's session id. */
  const procs = new Map<string, AcpProcess>();
  /** Restarts under way, by the agent's session id. */
  const spawning = new Map<string, AcpSpawning>();
  /** Every message a session's processes wrote, counted across them by the Inbox's id (`live.polls` never goes back). */
  const polls = new Map<string, number>();
  /** Sessions whose turn an earlier Inbox's exit cut short (`turnCut`), by the agent's id: its record and launch's folder. */
  const goOn = new Map<string, AcpTurnRecord & { dir: string; said?: boolean }>();
  let threads: LaunchPermissionContext | null = null;
  let permissions: AcpPermissions | null = null;
  let rpcIds = 0;

  /** The cut turn's one note (keyed by the cut process). Not going on: its record goes too, so no later start says it again. */
  const cutNote = (launch: InboxLaunchRecord, cut: AcpTurnRecord & { said?: boolean; dir?: string }, after?: string) => {
    if (cut.said) return;
    cut.said = true;
    if (after !== undefined && cut.dir) clearAcpTurn(cut.dir);
    const root = threads?.rootOf(launch.id);
    const session = launch.session ?? root?.to?.session;
    if (threads && root && session) writeLaunchNote(threads, root, { author: { host: spec.agent, session, name }, body: acpCutNote(name, after), key: `${spec.notePrefix}-cut-${launch.id}-${cut.pid ?? 0}-${cut.startedAt ?? 0}` }, ctx.log);
  };

  const running = (ref: string): AcpProcess | null => {
    const p = procs.get(ref);
    return p && !p.exited ? p : null;
  };
  const bySession = (session: string): AcpProcess | null => {
    for (const p of procs.values()) if (p.session === session && !p.exited) return p;
    return null;
  };

  /**
   * False when the write failed at once; `onGone` runs when it fails, at once or later (the agent gone: its exit is
   * recorded by `ended`).
   */
  const write = (p: AcpProcess, message: AcpRpc, onGone?: () => void): boolean =>
    writeToChild(p.proc.stdin as ChildInput, `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`, onGone);
  /** A request; `ms` null waits as long as it takes (a turn). */
  const request = (p: AcpProcess, method: string, params: AcpRpc, ms: number | null = requestMs): Promise<AcpRpc> =>
    new Promise((resolveRpc, rejectRpc) => {
      if (p.exited) return rejectRpc(new AcpRpcError(`${name} is not running`));
      const id = `inbox-${++rpcIds}`;
      const timer = ms === null ? null : setTimeout(() => {
        p.waiters.delete(id);
        rejectRpc(new AcpRpcError(`${name} did not answer ${method} within ${Math.round(ms / 1000)} s`, null, true));
      }, ms);
      const clear = () => {
        if (timer) clearTimeout(timer);
      };
      p.waiters.set(id, {
        resolve: (result) => {
          clear();
          resolveRpc(result);
        },
        reject: (error) => {
          clear();
          rejectRpc(error);
        },
      });
      write(p, { id, method, params }, () => {
        clear();
        p.waiters.delete(id);
        rejectRpc(new AcpRpcError(`${name} is not running`));
      });
    });

  const kill = (p: AcpProcess, signal: NodeJS.Signals) => {
    if (!p.exited) killLaunchChild(p.proc, ctx.platform, signal);
  };

  /** One note from the session in the launch's thread (a failed turn). */
  const note = (p: AcpProcess, body: string, key: string, turnError = false) => {
    const root = threads?.rootOf(p.launchId);
    if (!threads || !root) return;
    writeLaunchNote(threads, root, { author: { host: spec.agent, session: p.session, name }, body, key, turnError }, ctx.log);
  };

  /** Every caller waiting for a turn is told it will not get one (the process ends). */
  const releaseWaiting = (p: AcpProcess) => {
    for (const waiter of p.waiting.splice(0)) waiter(false);
  };
  /**
   * True once the caller holds the next turn (no turn runs, none waits before it), and must start it at once with
   * `prompt`; false when the process ends or is ending, or `signal` aborts first.
   */
  const takeTurn = (p: AcpProcess, signal?: AbortSignal): Promise<boolean> => {
    if (p.exited || p.ending !== null || signal?.aborted) return Promise.resolve(false);
    if (!p.turn && p.waiting.length === 0) {
      // Held at once: another caller in the same tick must wait for it.
      p.turn = { since: Date.now(), prompts: new Set(), latest: null };
      return Promise.resolve(true);
    }
    return new Promise((resolveTurn) => {
      const waiter = (ok: boolean) => {
        signal?.removeEventListener("abort", onAbort);
        resolveTurn(ok);
      };
      const onAbort = () => {
        const at = p.waiting.indexOf(waiter);
        if (at >= 0) p.waiting.splice(at, 1);
        waiter(false);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      p.waiting.push(waiter);
    });
  };

  /** The turn is over: the next caller waiting gets it (held for it at once), or none does when the process is ending. */
  const handOn = (p: AcpProcess) => {
    p.turn = null;
    const next = p.waiting.shift();
    if (!next) return;
    const ok = !p.exited && p.ending === null;
    if (ok) p.turn = { since: Date.now(), prompts: new Set(), latest: null };
    next(ok);
    if (!ok) releaseWaiting(p);
  };

  /**
   * One turn: the text as `session/prompt`; when it ends, the next caller waiting gets the turn. `item`: the Inbox item
   * the text is for (the wake's), null for the Inbox's own words (a Deny's reason). `into`: the running turn it goes
   * into (Send now), else a new one. Resolves to null once the prompt is in, else to why it never went in: the agent
   * refused it while that turn still runs, or the process ended (or `signal` aborted: it is about to) before it took it.
   */
  const prompt = (p: AcpProcess, text: string, item: string | null, into: AcpProcess["turn"] = null, signal?: AbortSignal, pickup = false): Promise<string | null> => {
    const turn: NonNullable<AcpProcess["turn"]> = into ?? { since: Date.now(), prompts: new Set(), latest: null };
    const before = turn.latest;
    p.turn = turn;
    // A new turn starts with no call open; Send now goes into the running turn, whose calls stay open.
    if (into === null) {
      p.openCalls.clear();
      p.words = "";
      markAcpTurn(ctx.launchDir(p.launchId), { ref: p.ref, pid: p.proc.pid, startedAt: p.startedAt, item, ...(pickup ? { goOn: true } : {}) });
    }
    p.failed = null;
    if (!into) ctx.steps?.turnStart(p.launchId);
    threads?.onChange();
    // Unique across Inbox runs: a note's idempotency key never meets an earlier run's.
    const turnKey = `${p.ref}-${randomUUID()}`;
    turn.prompts.add(turnKey);
    turn.latest = turnKey;
    let settle!: (refusal: string | null) => void;
    const settled = new Promise<string | null>((resolve) => (settle = resolve));
    /** An answer came. One that came of the process ending (a cancelled turn) is no sign that it took the prompt. */
    const enter = () => settle(into !== null && (p.exited || p.ending !== null) ? `${name} ended first` : null);
    if (into === null) enter();
    else {
      // agy answers the prompt before it as it takes this one.
      into.steered = enter;
      signal?.addEventListener("abort", () => settle(`${name} ended first`), { once: true });
    }
    // The run line's "couldn't answer" (`turnError`) for a turn whose note is in the thread, until the next turn starts.
    const failed = (text: string, again: string | null, line: string | null = null) => (p.failed = { key: turnKey, text, at: Date.now(), noted: true, item: again, ...(line ? { line } : {}) });
    /** The agent answered the prompt itself (not cancelled): the turn is over, even when the Inbox began to close first. */
    let answered = false;
    void request(p, "session/prompt", { sessionId: p.ref, prompt: [{ type: "text", text }] }, null)
      .then((result) => {
        answered = result.stopReason !== "cancelled";
        enter();
        // A later prompt took the turn over: that one's answer is the turn's.
        if (turn.latest !== turnKey) return;
        const said = spec.stopNote(result.stopReason);
        if (!said) {
          if (result.stopReason === "end_turn" && p.words && threads) postTurnWords(threads, { item, since: turn.since, author: { host: spec.agent, session: p.session, name }, text: p.words }, ctx.log);
          return;
        }
        note(p, said, `${spec.notePrefix}-stop-${p.launchId}-${turnKey}`, true);
        // A refusal repeats, and a token or turn limit would send the whole request again after the work done: no Try again.
        failed(said, null);
      })
      .catch((error: unknown) => {
        if (p.exited) return enter();
        const text = error instanceof Error ? error.message : String(error);
        if (into !== null && turn.prompts.size > 1) {
          // Refused while the turn it was for still runs: that turn's own answer is its answer, as before.
          if (turn.latest === turnKey) turn.latest = before;
          p.refusedSteer = true;
          return settle(text);
        }
        enter();
        if (turn.latest !== turnKey) return;
        if (existsSync(ctx.launchDir(p.launchId))) ctx.startLog(p.launchId, `${program} ${p.ref}: the turn ended with an error: ${text.slice(0, 2000)}`);
        ctx.log(`Inbox launch ${p.launchId}: a ${name} turn ended with an error: ${text.slice(0, 200)}`);
        const said = spec.promptFailure?.(error instanceof AcpRpcError ? error.code : null, text) ?? null;
        // Signed out (`promptFailure`): the run line says it, as a start that fails signed out does; no note.
        if (!said) note(p, launchTurnErrorNote(name, text), `${spec.notePrefix}-error-${p.launchId}-${turnKey}`, true);
        failed(said ?? text, item, said);
      })
      .finally(() => {
        turn.prompts.delete(turnKey);
        // Answered while another prompt of the turn runs: the work goes on under that one.
        if (turn.prompts.size > 0 && !p.exited) {
          turn.steered?.();
          return;
        }
        permissions?.turnEnded(p.ref);
        ctx.steps?.turnEnd(p.launchId);
        // An Inbox that closes during the turn keeps it on record: the next one tells the session to go on.
        if (p.ending !== "close" || answered) clearAcpTurn(ctx.launchDir(p.launchId));
        handOn(p);
        threads?.onChange();
      });
    return settled;
  };

  /** Whether a prompt can go into the turn that runs now (Send now): never while its approval waits for the person. */
  const steerable = (p: AcpProcess): boolean =>
    spec.steers === true && p.ready && !p.exited && p.ending === null && !p.refusedSteer && (p.turn?.prompts.size ?? 0) > 0 && permissions?.waiting(p.ref) !== true;

  /** Wait for the turn, then start it with `text` (asked for only then, when it is a function); false (and nothing sent) when it has nothing left to say, or the process ended, is ending, or `signal` aborted meanwhile. */
  const nextTurn = async (p: AcpProcess, text: string | LaunchTurnText, item: string | null, signal?: AbortSignal, pickup = false): Promise<boolean> => {
    if (!(await takeTurn(p, signal))) return false;
    if (p.exited || p.ending !== null || signal?.aborted) {
      // The turn held for this caller goes on, so neither Stop nor the next caller waits on a turn that never starts.
      handOn(p);
      return false;
    }
    const turn = typeof text === "string" ? { text, item } : text();
    if (!turn) {
      handOn(p);
      return false;
    }
    void prompt(p, turn.text, turn.item, null, undefined, pickup);
    return true;
  };

  const onMessage = (p: AcpProcess, message: AcpRpc) => {
    polls.set(p.session, (polls.get(p.session) ?? 0) + 1);
    const hasId = message.id !== undefined && message.id !== null;
    if (hasId && typeof message.method !== "string") {
      const waiter = p.waiters.get(String(message.id));
      if (!waiter) return;
      p.waiters.delete(String(message.id));
      if (message.error) waiter.reject(new AcpRpcError(String(message.error?.message ?? `${name} refused it`), typeof message.error?.code === "number" ? message.error.code : null));
      else waiter.resolve((message.result ?? {}) as AcpRpc);
      return;
    }
    if (typeof message.method !== "string") return;
    const params = (message.params ?? {}) as AcpRpc;
    if (hasId) {
      if (message.method === ACP_PERMISSION_REQUEST && permissions && p.ref && params.sessionId === p.ref) {
        // The tool call as its updates told it; the transport lays the request's own fields over it.
        permissions.asked(p, message.id, params, p.toolCalls.get(String(params.toolCall?.toolCallId)), p.cwd);
      } else {
        write(p, { id: message.id, error: { code: -32601, message: "The Plannotator Inbox cannot answer this request." } });
      }
      return;
    }
    if (message.method !== "session/update" || params.sessionId !== p.ref) return;
    p.outputAt = Date.now();
    const update = (params.update ?? {}) as AcpRpc;
    acpTrackOpen(p.openCalls, update);
    // Only a turn's own updates: `session/load` replays the session's history as updates, with no turn running.
    if (p.turn) ctx.steps?.acp(p.launchId, update);
    if (p.turn && update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") p.words = (p.words ?? "") + update.content.text;
    else if (p.turn && update.sessionUpdate === "tool_call") p.words = "";
    if (acpRememberCall(p.toolCalls, update, TOOL_CALLS_KEPT)) return;
    spec.onUpdate?.(p, update);
  };

  /** The Inbox MCP server for `session/new` and `session/load`. */
  const mcpServers = (session: string) => [spec.mcpServer(ctx.selfCommand, session, ctx.dataDir)];

  type SpawnResult = { ok: true; ref: string } | { ok: false; cancelled: boolean; missing: boolean; text: string; output: string; flagRefused?: true };
  /**
   * One process for a launch's session, as `spawnOnce`, with full permissions when the launch has them. A process that
   * refused the full-permissions flag (`fullFlagRefused`) is started again once without it; the launch stays full, so
   * the host answers its approvals itself (the spec's `permissions`), as for an agent with no flag.
   */
  const spawnAgent = async (launch: InboxLaunchRecord, session: string, ref: string | null, login: Readonly<LaunchEnv>, cancelled: () => boolean): Promise<SpawnResult> => {
    const full = inboxLaunchFullPermissions(launch);
    const first = await spawnOnce(launch, session, ref, login, cancelled, full);
    if (first.ok || !first.flagRefused) return first;
    ctx.log(`Inbox launch ${launch.id}: ${name} refused its full-permissions flag; started again without it, its approvals answered by the host`);
    return spawnOnce(launch, session, ref, login, cancelled, false);
  };
  /**
   * One process for a launch's session (`ref`: load it; null: make a new one), in the launch's folder; resolves once
   * the session is loaded on it (or it could not be). Nothing is spawned once `cancelled()`.
   */
  const spawnOnce = async (launch: InboxLaunchRecord, session: string, ref: string | null, login: Readonly<LaunchEnv>, cancelled: () => boolean, full: boolean): Promise<SpawnResult> => {
    const env = spec.spawnEnv(login.PATH ? login : ((await ctx.environment()).env as LaunchEnv), launch.model, { session, dataDir: ctx.dataDir });
    const path = spec.find(ctx.platform, env, launch.folder) ?? programIn(await ctx.environment(), launch.folder);
    if (!path) return { ok: false, cancelled: false, missing: true, text: `${program} is not on the login PATH.`, output: `${program} not found` };
    if (cancelled()) return { ok: false, cancelled: true, missing: false, text: "", output: "" };
    let proc: ReturnType<typeof Bun.spawn>;
    const startedAt = Date.now();
    try {
      proc = Bun.spawn(launchCliArgv(spec.argv(path, full), ctx.platform, (command) => findLaunchCli(command, ctx.platform, env, launch.folder)), { cwd: launch.folder, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, cancelled: false, missing: false, text: acpCause(text), output: text };
    }
    const p: AcpProcess = { launchId: launch.id, session, nonce: randomUUID(), ref: ref ?? "", cwd: launch.folder, proc, startedAt, exited: false, exitCode: null, ending: null, ready: false, turn: null, waiting: [], waiters: new Map(), toolCalls: new Map(), openCalls: new Set(), stderr: "", ended: null as never };
    p.ended = proc.exited.then((code) => {
      p.exited = true;
      p.exitCode = code;
      p.turn = null;
      ctx.steps?.turnEnd(p.launchId);
      p.ready = false;
      releaseWaiting(p);
      for (const waiter of p.waiters.values()) waiter.reject(new AcpRpcError(`${name} is not running`));
      p.waiters.clear();
      permissions?.processEnded(p);
      if (existsSync(ctx.launchDir(launch.id))) {
        ctx.startLog(launch.id, `${program} ${p.ref || "(no session)"}: exited ${code}${p.ending ? ` (${p.ending})` : ""}${p.stderr.trim() ? `\n[stderr]\n${p.stderr.trim().slice(-2000)}` : ""}`);
      }
      threads?.onChange();
      return code;
    });
    if (ref) procs.set(ref, p);
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at).replace(/\r$/, "");
            buffer = buffer.slice(at + 1);
            if (!line.trim()) continue;
            try {
              onMessage(p, JSON.parse(line) as AcpRpc);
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
    const stderrRead = (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) p.stderr = `${p.stderr}${decoder.decode(chunk, { stream: true })}`.slice(-8000);
      } catch {
        // Closed.
      }
    })();
    let answered = false;

    const fail = async (why: string): Promise<SpawnResult> => {
      const endedItself = p.exited;
      if (!p.exited) {
        closeChildInput(p.proc.stdin as ChildInput);
        kill(p, "SIGTERM");
      }
      await Promise.race([p.ended, Bun.sleep(2_000)]);
      // A process that ignores SIGTERM is not left running behind a failed start.
      kill(p, "SIGKILL");
      if (ref && procs.get(ref) === p) procs.delete(ref);
      const said = endedItself ? p.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200) : undefined;
      return { ok: false, cancelled: false, missing: false, text: acpCause(said && !why ? said : why || said || "It exited before it answered"), output: `${program}\n${p.stderr.trim().slice(-2000)}` };
    };
    try {
      const hello = await request(p, "initialize", ACP_INITIALIZE, readyMs);
      answered = true;
      p.closes = typeof spec.closeSession === "function" ? spec.closeSession(hello) : spec.closeSession;
      const unusable = spec.initialized?.(hello) ?? null;
      if (unusable) return await fail(unusable);
      const auth = spec.authenticate?.(hello, env) ?? null;
      if (typeof auth === "string") return await fail(auth);
      if (auth) await request(p, "authenticate", auth, readyMs);
      if (ref && spec.cannotLoad && hello.agentCapabilities?.loadSession !== true) return await fail(spec.cannotLoad);
      // A coordinator's other ticked projects, for an agent that says it takes them; sent with every load, as ACP asks (agy 1.5.30 keeps one it had when a later load leaves it out).
      const takesFolders = !!hello.agentCapabilities?.sessionCapabilities?.additionalDirectories;
      const also = launch.also_folders && takesFolders ? { additionalDirectories: launch.also_folders } : {};
      let id: string;
      let answer: AcpRpc;
      if (ref) {
        // The agent replays the history as updates before it answers: none of it is a turn.
        answer = await request(p, "session/load", { sessionId: ref, cwd: launch.folder, mcpServers: mcpServers(session), ...also }, readyMs);
        // The replayed history's tool calls are over: none of their input may be merged into a new call.
        p.toolCalls.clear();
        id = ref;
      } else {
        answer = await request(p, "session/new", { cwd: launch.folder, mcpServers: mcpServers(session), ...also }, readyMs);
        if (typeof answer.sessionId !== "string" || !answer.sessionId) return await fail(`${name} answered session/new without a session`);
        id = answer.sessionId;
        p.ref = id;
        procs.set(id, p);
      }
      const chose = spec.choose ? await spec.choose(answer ?? {}, launch, (configId, value) => request(p, "session/set_config_option", { sessionId: id, configId, value }, readyMs)) : null;
      p.ready = true;
      ctx.startLog(launch.id, `${program} in ${launch.folder}\nready: session ${id}${ref ? " (loaded)" : ""}${launch.model ? `, model ${launch.model}` : ""}${chose ? `\n${chose}` : ""}`);
      return { ok: true, ref: id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Ended before it answered `initialize`, saying it does not know the full-permissions flag: an older agent.
      if (full && !answered && spec.fullFlagRefused && !(error instanceof AcpRpcError && error.timedOut)) {
        await Promise.race([p.ended, Bun.sleep(2_000)]);
        await Promise.race([stderrRead, Bun.sleep(1_000)]);
        if (p.exited && spec.fullFlagRefused(p.stderr)) {
          const failed = await fail("");
          return failed.ok ? failed : { ...failed, flagRefused: true };
        }
      }
      if (!answered && spec.exitedEarly && !(error instanceof AcpRpcError && error.timedOut)) {
        await Promise.race([p.ended, Bun.sleep(2_000)]);
        await Promise.race([stderrRead, Bun.sleep(1_000)]);
        const early = p.exited ? spec.exitedEarly(p.stderr) : null;
        if (early) return await fail(early);
      }
      const said = spec.startFailure(error instanceof AcpRpcError ? error.code : null, message);
      if (said) return await fail(said);
      return await fail(p.exited ? "" : message);
    }
  };

  /** End a process: cancel its turn (only while one runs), close the session, close stdin, and signal it only if it lingers. */
  const end = async (p: AcpProcess, why: AcpEnding): Promise<number | null> => {
    if (p.exited) return p.exitCode;
    p.ending ??= why;
    releaseWaiting(p);
    if (p.turn && p.ref) {
      write(p, { method: "session/cancel", params: { sessionId: p.ref } });
      // A turn waiting on an approval ends only once that is answered.
      permissions?.turnEnded(p.ref);
      const turnOver = (async () => {
        while (p.turn && !p.exited) await Bun.sleep(50);
      })();
      await Promise.race([turnOver, Bun.sleep(interruptMs)]);
    }
    // The agent's lock on the session goes with it, so a Terminal can open the session at once.
    if (p.closes && p.ready && p.ref) await request(p, "session/close", { sessionId: p.ref }, interruptMs).catch(() => undefined);
    closeChildInput(p.proc.stdin as ChildInput);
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

  type ResumeResult = LaunchHostResult & { failure: { code: "untrusted" | "failed"; text: string } | null };
  const nothing = (text: string): ResumeResult => ({ exitCode: 0, text, failure: null });

  return {
    agent: spec.agent,
    name,
    connector: "Inbox MCP server",
    shellNames: spec.shellNames,

    /** Full permissions only when Settings → Agents' switch is on (never set: off); else the agent's own approval mode. */
    startOf: () => launchSettingStartOf(ctx),
    /** The ACP server never refuses a folder. */
    trusts: () => true,

    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv }) {
      const session = randomUUID();
      const result = await spawnAgent(launch, session, null, input.login, () => false);
      if (!result.ok) {
        ctx.startLog(launch.id, result.output);
        return { ok: false as const, code: result.missing ? ("missing" as const) : ("failed" as const), text: result.text };
      }
      return { ok: true as const, session, ref: result.ref };
    },

    /** What this Inbox's processes say: running (busy or idle), stopped once one ended, absent when none ran here. */
    async sessions() {
      return (ref: string) => {
        const p = procs.get(ref);
        if (!p) return "absent" as const;
        return p.exited ? { status: null, state: "stopped", waitingFor: null } : { status: p.turn ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    /** The session's process, once the session is loaded on it: busy while a turn runs; every message it writes counts. */
    live(session: string): LaunchLive | null {
      const p = bySession(session);
      if (!p || !p.ready) return null;
      return { busy: p.turn !== null, busySince: p.turn?.since ?? null, polls: polls.get(session) ?? 0, lastOutputAt: p.outputAt ?? null, callOpen: p.openCalls.size > 0 };
    },

    /** Whether Send now can put an item into the session's running turn. */
    steerable(session: string): boolean {
      const p = bySession(session);
      return p !== null && steerable(p);
    },

    /** The error, refusal or limit its last `session/prompt` answered (its note is already in the thread). */
    turnError(_launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      return bySession(session)?.failed ?? null;
    },

    /** A new process on the session (`session/load`): the waiting reply then goes in as a turn (`deliver`). */
    async resume(launch: InboxLaunchRecord): Promise<ResumeResult> {
      const ref = launch.session_ref!;
      const session = launch.session ?? threads?.rootOf(launch.id)?.to?.session;
      if (!session) return { exitCode: 1, text: "no Inbox session id on the launch", failure: { code: "failed", text: "This session can't be continued from the Inbox." } };
      if (spawning.has(ref)) return nothing("starting already");
      const old = running(ref);
      if (old?.ready) return nothing("already running here");
      let finish!: () => void;
      const mark: AcpSpawning = { cancel: null, done: new Promise<void>((done) => (finish = done)) };
      spawning.set(ref, mark);
      const cut = goOn.get(ref);
      try {
        if (old) await end(old, "restart");
        // A cut turn's process (the last Inbox's) is gone before the session loads: never two processes on it.
        if (cut) await acpTurnProcessGone(cut, () => mark.cancel !== null, (line) => ctx.startLog(launch.id, line));
        const login = await ctx.loginEnv().catch((): LaunchEnv => ({}));
        if (mark.cancel) return nothing(`${mark.cancel === "stop" ? "stopped" : "opened in Terminal"} during the restart: nothing started`);
        const result = await spawnAgent(launch, session, ref, login, () => mark.cancel !== null);
        if (mark.cancel) {
          const p = running(ref);
          if (p) await end(p, mark.cancel);
          return nothing(`${mark.cancel === "stop" ? "stopped" : "opened in Terminal"} during the restart: ${p ? "ended as it came up" : "nothing started"}`);
        }
        if (!result.ok) {
          if (cut) cutNote(launch, cut, spec.cannotLoad && result.text === acpCause(spec.cannotLoad) ? spec.cannotLoad : "It didn't start again.");
          return { exitCode: 1, text: result.output, failure: { code: "failed", text: result.text } };
        }
        // Its turn was cut short by the Inbox's exit: it goes on, as the first turn here (a waiting reply comes after).
        const p = running(ref);
        // Said before the go-on turn starts, in an earlier millisecond: a session message from the turn's start on stands for its answer (`postTurnWords`).
        if (p && cut && !p.exited && p.ending === null) {
          cutNote(launch, cut);
          await Bun.sleep(2);
        }
        if (p && goOn.delete(ref) && (await nextTurn(p, RESTART_WORDS, cut?.item ?? null, undefined, true))) return nothing(`${program}, session/load ${ref}: ready, its cut turn goes on`);
        return nothing(`${program}, session/load ${ref}: ready`);
      } catch (error) {
        // Never a go-on that fails every later start: the reply and Try again then start the session as usual.
        goOn.delete(ref);
        throw error;
      } finally {
        // Stopped or opened in Terminal meanwhile: the cut turn is the person's now.
        if (mark.cancel) goOn.delete(ref);
        if (cut) cutNote(launch, cut, "");
        spawning.delete(ref);
        finish();
      }
    },

    /**
     * The wake's text as a turn: at once, or once the running turn ends (a restart under way is waited for too). A
     * Stop, Delete or exit meanwhile answers `hold`, as the engine does for a stopped session: the item
     * waits in the Inbox for the session's next start, never recorded as delivered. `how.now` (Send now): into the
     * turn that runs, or `hold` when nothing can go into it now (the hand-off that waits for its end takes the item).
     * What Open in Terminal kept from going in answers `handoff`, so the engine starts no second agent for it.
     */
    async deliver(launch: InboxLaunchRecord, text: string | LaunchTurnText, signal: AbortSignal, item?: string, how?: { now?: boolean }): Promise<LaunchHostDelivery> {
      const ref = launch.session_ref;
      if (!ref) return { failed: "the session has not started" };
      const under = spawning.get(ref);
      if (under) await under.done;
      if (under?.cancel === "handoff") return "handoff";
      const p = running(ref);
      if (!p?.ready) return { failed: `${name} is not running` };
      const kept = () => (p.ending === "handoff" ? "handoff" : "hold");
      if (how?.now) {
        if (signal.aborted || !steerable(p)) return kept();
        const given = typeof text === "string" ? { text, item: item ?? null } : text();
        if (!given) return "hold";
        const refusal = await prompt(p, given.text, given.item, p.turn, signal);
        if (refusal === null) return "delivered";
        return p.ending === "handoff" ? "handoff" : { failed: `${name} took no message during its turn: ${refusal}` };
      }
      return (await nextTurn(p, text, item ?? null, signal)) ? "delivered" : kept();
    },

    /** The turn is cancelled (while one runs) and the process ends; a restart under way is cancelled and waited for. */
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
    /** The agent keeps its sessions (its own history and resume): nothing to remove. */
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: `${name} keeps its own sessions` }),
    /** The agent keeps its sessions by id, not by folder: nothing of a scratch folder's to purge. */
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: `${name} keeps its sessions by id, not by folder` }),

    /** Only while no process of this Inbox holds the session (one opens it at a time). */
    attach(launch: InboxLaunchRecord): string | null {
      const ref = launch.session_ref;
      if (!ref || running(ref) || spawning.has(ref)) return null;
      return spec.attachCommand(launch.folder, ref, ctx.platform);
    },
    /**
     * Open in Terminal: the agent's own resume on the session. With the Inbox's process running, it ends first (its
     * turn cancelled) and the command waits for it; a restart under way is cancelled.
     */
    terminal(launch: InboxLaunchRecord): string {
      const ref = launch.session_ref;
      // The session is the person's in Terminal now: no turn of it goes on by itself, now or after a restart.
      clearAcpTurn(ctx.launchDir(launch.id));
      if (ref) goOn.delete(ref);
      if (!ref) return spec.freshCommand(launch.folder, ctx.platform);
      const mark = spawning.get(ref);
      if (mark && mark.cancel === null) mark.cancel = "handoff";
      const p = running(ref);
      if (!p) return spec.attachCommand(launch.folder, ref, ctx.platform);
      void end(p, "handoff");
      return spec.handoffCommand(launch.folder, ref, p.proc.pid, ctx.platform);
    },

    /**
     * An earlier Inbox closed (or died) during a turn of the launch's session: its next `resume` tells it to go on. Read
     * once, at the Inbox's start (the record goes as it is read, so a failed pickup is not tried again by a later start;
     * Try again and the person's reply still continue it here). Stop and Open in Terminal forget it. A turn the pickup
     * itself started is never picked up by itself again: if it was cut too, it waits for the person's reply. The thread's
     * note waits for the pickup's outcome; an Inbox that ends before it leaves the next one to say only that it stopped.
     */
    turnCut(launch: InboxLaunchRecord): boolean {
      const ref = launch.session_ref;
      const dir = ctx.launchDir(launch.id);
      const record = ref ? takeAcpTurn(dir, ref) : null;
      if (!ref || !record) return false;
      if (record.goOn) {
        if (record.unsaid) cutNote(launch, record, "");
        return false;
      }
      markAcpTurn(dir, { ...record, goOn: true, unsaid: true });
      goOn.set(ref, { ...record, dir });
      return true;
    },

    /** No process of this Inbox runs the session (it ended, or never ran here), and no restart is under way. */
    processEnded(ref: string): boolean {
      return !running(ref) && !spawning.has(ref);
    },

    /** The agent's approvals on the permission card, answered on the process that asked. */
    permissions(context: LaunchPermissionContext) {
      threads = context;
      permissions = spec.permissions({
        ...context,
        log: context.log ?? ctx.log,
        respond: (target, id, result) => !target.exited && write(target as AcpProcess, { id, result }),
        followUp: (target, text) => {
          const p = target as AcpProcess;
          void nextTurn(p, text, null);
        },
      });
      return permissions;
    },

    /** The words after "<name> stopped." when the person did not press Stop: why this session is not running. */
    stoppedNote(launch: InboxLaunchRecord): string | null {
      const ref = launch.session_ref;
      if (!ref) return null;
      const p = procs.get(ref);
      if (p?.exited && p.ending === null) return spec.stopped.itself(p.exitCode);
      if (p?.exited && p.ending === "handoff") return spec.stopped.handoff;
      return spec.stopped.restarted;
    },

    /** The Inbox stops: every process's stdin closes (the agent saves and exits); a restart under way starts nothing. */
    close() {
      for (const mark of spawning.values()) mark.cancel = "stop";
      for (const p of procs.values()) {
        if (p.exited) continue;
        p.ending ??= "close";
        closeChildInput(p.proc.stdin as ChildInput);
        const timer = setTimeout(() => {
          kill(p, "SIGTERM");
        }, 2_000);
        (timer as { unref?: () => void }).unref?.();
      }
    },
  } satisfies Omit<LaunchHost, "available">;
}
