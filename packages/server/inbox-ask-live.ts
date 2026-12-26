/**
 * Plannotator Inbox: Ask AI's live answers. The agent session that owns a
 * thread answers from its running session, over Ask this session's pull bridge
 * (packages/ai/session-bridge-pull.ts), with one bridge per agent session,
 * made when a question needs it.
 *
 *   1. POST /ask claims the session's one slot, which holds the thread and the
 *      turn: the bridge's `ask` sees neither, and one session can own several
 *      threads. Another turn in the slot answers `409 ask_busy`.
 *   2. While the slot is held and the host's client has not connected, every
 *      poll answer says a question waits, and a held poll ends at once.
 *   3. The client polls `/api/inbox/ask/<session>` with the Inbox's own token.
 *      POST /ask waits for that first poll, at most 5 seconds: a new bridge
 *      reports `ready` until polled, so a query before it would skip the busy
 *      check and go into the agent's running work.
 *   4. POST /ask names a provider for that one turn. The window's AI session
 *      must name it, so a session is bound to its turn by what POST /ask said,
 *      and never by whatever holds the slot when it arrives.
 *   5. The window runs a query on that session. The answer is kept here as it
 *      streams and written when it ends, or what came of it on a failure,
 *      whether or not a browser is still reading. It is written only if the
 *      turn is still there: End and a thread delete stop the question, and the
 *      file does not come back.
 *
 * The slot frees when the query ends for any reason, or after 30 seconds if
 * none starts. A busy answer ends the query, so a retry claims the slot again
 * with the same turn id. A bridge idle for 10 minutes is closed, which tells
 * the host to stop its client, and the next question makes a new one.
 *
 * A question's end can be lost: a post too large for the Inbox, a dropped post,
 * or a second process of the agent that never heard of the question. Polls keep
 * the bridge alive and nothing sends an end twice, so a host's own status is
 * what ends it: every host reports `busy` while it has a question, so `ready`
 * with no word for 20 seconds, past the hosts' own 15 second delivery checks,
 * means it has none. The words so far are saved as `gone`.
 *
 * An Antigravity session has no client here: a copy of it answers (inbox-antigravity-side.ts), so nothing connects and
 * the session's own work is never waited for. The slot, the saved answer and Stop are the same.
 */

import { createAIEndpoints } from "@plannotator/ai/endpoints";
import { ProviderRegistry } from "@plannotator/ai/provider";
import {
  SessionBridgeProvider,
  type SessionBridge,
  type SessionBridgeErrorCode,
  type SessionBridgeHost,
  type SessionBridgeSession,
} from "@plannotator/ai/session-bridge";
import { createPullSessionBridge, SESSION_BRIDGE_EVENT_PATH, SESSION_BRIDGE_POLL_PATH, type PullSessionBridge } from "@plannotator/ai/session-bridge-pull";
import { SessionManager } from "@plannotator/ai/session-manager";
import type { AIContext, AIMessage, AIQueryOptions, AISession, CreateSessionOptions } from "@plannotator/ai/types";
import { INBOX_ASK_CUT_NOTE, INBOX_ASK_FILE_MAX, INBOX_ASK_TEXT_MAX, updateInboxAskTurn, type InboxAskTurn } from "@plannotator/shared/inbox/ask";
import { INBOX_ASK_BRIDGE_PREFIX } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** What tests shorten. */
export interface InboxAskTimes {
  /** How long POST /ask waits for the host's first poll. */
  connectWaitMs?: number;
  /** How long a slot waits for its query. */
  slotMs?: number;
  /** How long a bridge stays after its last ask. */
  idleMs?: number;
  /** Between tries of an answer that could not be written. */
  writeRetryMs?: number;
  /** Silence after which the host is gone (the bridge's 30 s). */
  goneAfterMs?: number;
  /** How long a host with a question may say `ready`, with no word of it, before the question counts as lost. */
  readyGraceMs?: number;
}

const WRITE_TRIES = 30;
const BRIDGE_HOSTS: ReadonlySet<string> = new Set(["pi", "opencode", "claude-code", "t3"]);
const HOST_PATH = new RegExp(`^${INBOX_ASK_BRIDGE_PREFIX}([^/]+)(${SESSION_BRIDGE_POLL_PATH}|${SESSION_BRIDGE_EVENT_PATH})$`);

interface Slot {
  threadId: string;
  turnId: string;
  /** The query answering this turn, once the window started it. */
  query: SessionBridgeSession | null;
  /** Frees a slot no query took. */
  timer: ReturnType<typeof setTimeout> | null;
  /** The answer so far; null until the question went to the host. */
  text: string | null;
  /** Looks for a lost end while the question is with the host. */
  watch: ReturnType<typeof setInterval> | null;
  /** How it ended is settled, and written. */
  settled: boolean;
}

interface LiveBridge {
  session: string;
  providerId: string;
  pull: Pick<PullSessionBridge, "bridge" | "connected" | "handle" | "dispose">;
  slot: Slot | null;
  idle: ReturnType<typeof setTimeout> | null;
}

/** A turn holding a slot: what POST /ask gets back. */
export interface InboxAskClaim {
  bridge: LiveBridge;
  slot: Slot;
}

/**
 * An AI session's context here. inbox-ask.ts builds it, and never takes it from
 * the window: `turn` says which turn the session answers, and the surface the
 * agent reads names the thread's subject.
 */
export type InboxAskContext = AIContext & { turn: string };

/** What POST /ask hands the window as `provider_id`: this bridge's provider, for this one turn. */
const turnProvider = (bridge: LiveBridge, slot: Slot): string => `${bridge.providerId}#${slot.turnId}`;

type AskFailure = NonNullable<InboxAskTurn["unanswered"]>;

/** A query that says why it failed, in the words the window gets, whether or not a window still reads. */
class InboxAskQuery extends SessionBridgeSession {
  private readonly failed: (query: SessionBridgeSession, failure: AskFailure) => void;

  constructor(provider: SessionBridgeProvider, context: AIContext, failed: InboxAskQuery["failed"]) {
    super(provider, context);
    this.failed = failed;
  }

  override async *query(prompt: string, options?: AIQueryOptions): AsyncIterable<AIMessage> {
    for await (const message of super.query(prompt, options)) {
      if (message.type === "error") this.failed(this, { ...(message.code ? { code: message.code } : {}), error: message.error });
      yield message;
    }
  }
}

/** Ask this session's provider, with the slot's say over which query may run. */
class InboxAskProvider extends SessionBridgeProvider {
  private readonly slotHooks: {
    made(query: SessionBridgeSession, turn: string | undefined): void;
    take(query: SessionBridgeSession): boolean;
    failed(query: SessionBridgeSession, failure: AskFailure): void;
    ended(query: SessionBridgeSession): void;
  };

  constructor(bridge: SessionBridge, slotHooks: InboxAskProvider["slotHooks"]) {
    super(bridge);
    this.slotHooks = slotHooks;
  }

  override async createSession(options: CreateSessionOptions): Promise<AISession> {
    const query = new InboxAskQuery(this, options.context, this.slotHooks.failed);
    this.slotHooks.made(query, (options.context as Partial<InboxAskContext>).turn);
    return query;
  }

  override claim(query: SessionBridgeSession): boolean {
    return this.slotHooks.take(query) && super.claim(query);
  }

  override release(query: SessionBridgeSession): void {
    super.release(query);
    this.slotHooks.ended(query);
  }
}

export function createInboxAskLive(options: {
  /** The Inbox's token: the connection gate's secret is the bridge's too, so no new one travels. */
  token: string;
  dir: string;
  /** The live session whose connection answers Ask AI for a thread's owner (agent `host`), and its host, else null. */
  askerOf: (session: string, host: string | null) => { session: string; host: string } | null;
  /** A conversation changed, or a turn stopped running. */
  onChange: (threadId: string) => void;
  /** Sessions a copy answers for (Antigravity's), and the bridge to one, told which turn it answers. */
  side?: {
    answers: (session: string, host: string | null) => boolean;
    bridge: (session: string, turn: () => { threadId: string; turnId: string }) => SessionBridge;
  };
  times?: InboxAskTimes;
}) {
  const { token, dir, onChange, side } = options;
  /** Who answers for an owner now: its own session, or the same agent's continuing one. */
  const askerOf = (session: string, host: string | null) => {
    if (host && side?.answers(session, host)) return { session, host };
    const asker = options.askerOf(session, host);
    return asker && BRIDGE_HOSTS.has(asker.host) ? asker : null;
  };
  const connectWaitMs = options.times?.connectWaitMs ?? 5_000;
  const slotMs = options.times?.slotMs ?? 30_000;
  const idleMs = options.times?.idleMs ?? 10 * 60_000;
  const writeRetryMs = options.times?.writeRetryMs ?? 1_000;
  const readyGraceMs = options.times?.readyGraceMs ?? 20_000;

  const bridges = new Map<string, LiveBridge>();
  const registry = new ProviderRegistry();
  const sessionManager = new SessionManager();
  const waitListeners = new Set<(session: string) => void>();
  let stopped = false;

  // The gate on every /api/ai path is the ask routes' own (inbox-ask.ts).
  const endpoints = createAIEndpoints({ registry, sessionManager, authorizeSessionBridgeRequest: () => true, keepRunningOnDisconnect: true });

  const write = (slot: Slot, patch: Partial<InboxAskTurn>, tries = 0): void => {
    try {
      if (updateInboxAskTurn(dir, slot.threadId, slot.turnId, patch)) onChange(slot.threadId);
    } catch (error) {
      // A passing read or disk failure must not cost the answer, and a damaged file cannot take it.
      const damaged = error instanceof InboxError && error.code === "ask_damaged";
      if (damaged || stopped || tries + 1 >= WRITE_TRIES) {
        process.stderr.write(`Inbox: an Ask AI answer for ${slot.threadId} was not saved: ${error instanceof Error ? error.message : String(error)}\n`);
        return;
      }
      const timer = setTimeout(() => write(slot, patch, tries + 1), writeRetryMs);
      (timer as { unref?: () => void }).unref?.();
    }
  };

  /** How the question ended. A failure with no words is the query's to write (`failed`). */
  const settle = (slot: Slot, code: SessionBridgeErrorCode | null, finalAnswer?: string): void => {
    if (slot.settled) return;
    slot.settled = true;
    if (slot.watch) clearInterval(slot.watch);
    const text = finalAnswer || slot.text || "";
    const answer = text.length > INBOX_ASK_TEXT_MAX ? `${text.slice(0, INBOX_ASK_TEXT_MAX)}${INBOX_ASK_CUT_NOTE}` : text;
    const words: Partial<InboxAskTurn> = answer ? { answer, answered_at: new Date().toISOString(), unanswered: undefined } : {};
    if (code === "aborted") write(slot, { ...words, stopped: true });
    else if (answer) write(slot, { ...words, ...(code ? { failure: code === "gone" || code === "taken_over" ? code : "failed" } : {}) });
  };

  const free = (bridge: LiveBridge, slot: Slot): void => {
    if (bridge.slot !== slot) return;
    bridge.slot = null;
    if (slot.timer) clearTimeout(slot.timer);
    // The question reached the host and no end came: only an abort leaves one, and the bridge may never say so.
    if (slot.text !== null) settle(slot, "aborted");
    if (!stopped && bridges.get(bridge.session) === bridge) {
      bridge.idle = setTimeout(() => close(bridge), idleMs);
      (bridge.idle as { unref?: () => void }).unref?.();
    }
    onChange(slot.threadId);
  };

  const close = (bridge: LiveBridge): void => {
    if (bridge.idle) clearTimeout(bridge.idle);
    bridge.idle = null;
    if (bridges.get(bridge.session) === bridge) bridges.delete(bridge.session);
    bridge.pull.dispose();
    registry.dispose(bridge.providerId);
  };

  const makeBridge = (session: string, host: SessionBridgeHost): LiveBridge => {
    const pull: LiveBridge["pull"] = side?.answers(session, host)
      ? { bridge: side.bridge(session, () => live.slot!), connected: true, handle: async () => new Response(null, { status: 404 }), dispose: () => {} }
      : createPullSessionBridge({
          token,
          host,
          modes: { turn: true, transient: false },
          // A `done` repeats the answer beside its last words, and JSON can double both: an answer at its limit has to arrive.
          maxBodyChars: INBOX_ASK_FILE_MAX,
          ...(options.times?.goneAfterMs !== undefined ? { goneAfterMs: options.times.goneAfterMs } : {}),
        });
    const live: LiveBridge = { session, providerId: `inbox-ask:${session}`, pull, slot: null, idle: null };
    /** The turn each AI session was made for: a late window's query can't answer a later turn. */
    const madeFor = new WeakMap<SessionBridgeSession, string>();
    const inner = pull.bridge;
    const wrapped: SessionBridge = {
      host: inner.host,
      modes: inner.modes,
      status: () => inner.status(),
      ...(inner.interrupt ? { interrupt: () => inner.interrupt!() } : {}),
      get interruptible() {
        return inner.interruptible;
      },
      detach: () => inner.detach?.(),
      ask(request, sink, signal) {
        const slot = live.slot;
        if (!slot) {
          sink.error("gone");
          return;
        }
        slot.text = "";
        // Stops the host's side: the person's Stop, or a lost end, which has to clear the bridge too.
        const stopHost = new AbortController();
        signal.addEventListener("abort", () => stopHost.abort(), { once: true });
        let heardAt = Date.now();
        slot.watch = setInterval(() => {
          if (inner.status() !== "ready") heardAt = Date.now();
          if (Date.now() - heardAt < readyGraceMs) return;
          settle(slot, "gone");
          sink.error("gone");
          stopHost.abort();
        }, Math.min(1_000, readyGraceMs / 4));
        (slot.watch as { unref?: () => void }).unref?.();
        inner.ask(
          request,
          {
            delta(text) {
              heardAt = Date.now();
              // One past the limit is what marks an answer as cut.
              if (slot.text!.length <= INBOX_ASK_TEXT_MAX) slot.text += text;
              sink.delta(text);
            },
            tool(name) {
              heardAt = Date.now();
              sink.tool?.(name);
            },
            done(answer) {
              settle(slot, null, answer);
              sink.done(answer);
            },
            error(code, message) {
              settle(slot, code);
              sink.error(code, message);
            },
          },
          stopHost.signal,
        );
      },
    };
    const provider = new InboxAskProvider(wrapped, {
      made(query, turn) {
        if (turn) madeFor.set(query, turn);
      },
      // A query needs a turn to answer: POST /ask made one, this session was made for it, and it is not taken.
      take(query) {
        const slot = live.slot;
        if (!slot || madeFor.get(query) !== slot.turnId || (slot.query && slot.query !== query)) return false;
        slot.query = query;
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = null;
        return true;
      },
      failed(query, { code, error }) {
        const slot = live.slot;
        if (slot?.query === query && !slot.text) write(slot, { unanswered: { ...(code ? { code } : {}), error: error.slice(0, INBOX_ASK_TEXT_MAX) } });
      },
      ended(query) {
        if (live.slot?.query === query) free(live, live.slot);
      },
    });
    registry.register(provider, live.providerId);
    bridges.set(session, live);
    return live;
  };

  const slotOf = (threadId: string): { bridge: LiveBridge; slot: Slot } | null => {
    for (const bridge of bridges.values()) {
      if (bridge.slot?.threadId === threadId) return { bridge, slot: bridge.slot };
    }
    return null;
  };

  /**
   * Take the session's slot for a turn, before anything is saved. The same turn
   * finds the slot it holds: a doubled POST, or an owner who changed while it
   * ran. One no query started leaves the old owner, so the owner of now answers.
   * A thread runs one turn at a time, whoever owns it.
   */
  const claim = (turn: { threadId: string; turnId: string; session: string; host: string | null }): InboxAskClaim => {
    const held = slotOf(turn.threadId);
    // The bridge is the answering session's: the one whose poll is told a question waits, and whose client connects.
    const asker = askerOf(turn.session, turn.host);
    const existing = bridges.get(asker?.session ?? turn.session);
    const sameTurn = held?.slot.turnId === turn.turnId;
    if (sameTurn && (held.slot.query || held.bridge === existing)) return held;
    if ((held && !sameTurn) || existing?.slot) throw new InboxError("ask_busy", "This agent is answering another question. Ask again when it finishes.");
    if (held) free(held.bridge, held.slot);
    if (!asker) throw new InboxError("ask_no_live_path", "This agent can't answer live.");
    if (existing && existing.pull.bridge.status() === "gone") close(existing);
    const bridge = bridges.get(asker.session) ?? makeBridge(asker.session, asker.host as SessionBridgeHost);
    if (bridge.idle) clearTimeout(bridge.idle);
    bridge.idle = null;
    const slot: Slot = { threadId: turn.threadId, turnId: turn.turnId, query: null, timer: null, text: null, watch: null, settled: false };
    bridge.slot = slot;
    slot.timer = setTimeout(() => free(bridge, slot), slotMs);
    (slot.timer as { unref?: () => void }).unref?.();
    if (!bridge.pull.connected) for (const listener of waitListeners) listener(asker.session);
    return { bridge, slot };
  };

  /** Whether a question waits for this session's client: every poll answer says so until it connects. */
  const waits = (session: string): boolean => {
    const bridge = bridges.get(session);
    return !!bridge?.slot && !bridge.pull.connected;
  };

  /** Wait for the host's first poll. False when none came: the slot is freed, and the turn stays saved. */
  const connected = async ({ bridge, slot }: InboxAskClaim): Promise<boolean> => {
    const deadline = Date.now() + connectWaitMs;
    while (!bridge.pull.connected && bridge.slot === slot && Date.now() < deadline) await Bun.sleep(25);
    if (bridge.pull.connected && bridge.slot === slot) return true;
    free(bridge, slot);
    return false;
  };

  /** The slot this `provider_id` names, while that turn still holds it. A late window's value names none. */
  const heldBy = (providerId: unknown): InboxAskClaim | null => {
    for (const bridge of bridges.values()) {
      if (bridge.slot && turnProvider(bridge, bridge.slot) === providerId) return { bridge, slot: bridge.slot };
    }
    return null;
  };

  /** Stop what runs for a thread: Stop, End, and a deleted thread. */
  const stopThread = (threadId: string): void => {
    const held = slotOf(threadId);
    if (!held) return;
    if (held.slot.query) held.slot.query.abort();
    else free(held.bridge, held.slot);
  };

  /** The client's two routes, behind the connection routes' gate. */
  const hostRoute = async (req: Request, url: URL): Promise<Response> => {
    const match = HOST_PATH.exec(url.pathname);
    let session: string | null = null;
    try {
      session = match ? decodeURIComponent(match[1]!) : null;
    } catch {
      // Not a session a bridge was made for.
    }
    const bridge = session === null ? undefined : bridges.get(session);
    if (!match || !bridge) throw new InboxError("ask_no_bridge", "No question has asked for this session.");
    // The bridge knows only its own two paths. The signal goes along: it is how a dropped client ends its poll.
    const inner = new Request(new URL(match[2]!, url), {
      method: req.method,
      headers: req.headers,
      signal: req.signal,
      ...(req.method === "POST" ? { body: await req.text() } : {}),
    });
    return (await bridge.pull.handle(inner)) ?? new Response(null, { status: 404 });
  };

  const stop = (): void => {
    stopped = true;
    for (const bridge of [...bridges.values()]) {
      if (bridge.slot && !bridge.slot.query) free(bridge, bridge.slot);
      close(bridge);
    }
    sessionManager.disposeAll();
    registry.disposeAll();
  };

  return {
    endpoints,
    claim,
    free: ({ bridge, slot }: InboxAskClaim) => free(bridge, slot),
    connected,
    heldBy,
    /** What POST /ask hands the window for the turn holding this slot. */
    providerOf: ({ bridge, slot }: InboxAskClaim): string => turnProvider(bridge, slot),
    /** Whether this session's connection can answer now: the icons' rule. */
    canAnswer: (session: string, host: string | null): boolean => askerOf(session, host) !== null,
    /** Whether this agent can ever answer live: a host with the pull bridge's client. */
    hostAnswers: (host: string | null): boolean => BRIDGE_HOSTS.has(host ?? ""),
    waits,
    onWaits(listener: (session: string) => void): () => void {
      waitListeners.add(listener);
      return () => waitListeners.delete(listener);
    },
    /** The turn that holds a slot for this thread: it is connecting or being answered. */
    running: (threadId: string): string | null => slotOf(threadId)?.slot.turnId ?? null,
    /** A held turn's query already started: its answer is on the way, and no second query can run. */
    answering: ({ slot }: InboxAskClaim): boolean => slot.query !== null,
    stopThread,
    /** After a deletion: stop what runs for a thread that is gone. */
    sweep(threadExists: (threadId: string) => boolean): void {
      for (const bridge of [...bridges.values()]) {
        if (bridge.slot && !threadExists(bridge.slot.threadId)) stopThread(bridge.slot.threadId);
      }
    },
    hostRoute,
    stop,
  };
}
