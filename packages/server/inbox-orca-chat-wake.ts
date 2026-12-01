/**
 * The Orca wake (#3869): the person's reply, message or tag for a Claude Code session that runs as an Orca chat goes
 * into that chat through Orca's own command while the session sleeps. Orca (orca.dev) runs a chat's Claude through the
 * Agent SDK. Whether Orca stops a chat's Claude by itself between turns is not known (the probe of Orca 1.4.282 saw it
 * still running minutes after a turn; Orca's window has a "Workspace Sleep" action); once it is not running, the
 * Claude Code mod in it stops polling, and without this the Inbox read the session as ended within a minute and the
 * reply waited for a resume that never came.
 *
 * Which chat: the mod's poll names it (INBOX_ORCA_CHAT_POLL_FIELD, Orca's ORCA_AGENT_SESSION_ID), for a chat the Inbox
 * started in Orca and one the person started there. Kept in `<inbox>/orca-chats.json` so a restarted Inbox still
 * knows it. A connection that never says one (an older mod) is not an Orca chat here: everything is as before.
 *
 * The mod always puts the reply in itself. While the session sleeps, this wake only rings a doorbell: a mail into a
 * chat Orca says it has open, which wakes the chat (Orca shows the mail as a turn), and the mod hands over what waits
 * at that turn's start (INBOX_ORCA_DOORBELL_*, `isInboxOrcaDoorbell` in the mod). Orca's own mail would invite an
 * answer through Orca (its `[Reply: orca orchestration reply …]` line, which needed a Bash permission in the probe of
 * Orca 1.4.282), so the mail holds none of the person's words and asks for nothing. Only Orca's public CLI (Orca
 * 1.4.281, github.com/stablyai/orca):
 *
 *   orca agent show orca_session_id:<chat> --json        { ok, result: { orcaSessionId, kind: "chat" | "terminal",
 *                                                          places: [...] } }: open in a workspace when `places` has
 *                                                          one (src/cli/agents/agent-conversations.ts, src/shared/
 *                                                          agent-conversations/agent-conversation-contracts.ts)
 *   orca orchestration send --from plannotator-inbox --to orca_session_id:<chat> --type status
 *     --subject "Plannotator Inbox" --body-file - --json { ok, result: { messageId } } (src/cli/specs/
 *                                                          orchestration.ts, src/cli/orchestration/messages/
 *                                                          message-send-handler.ts: "send = always wakes the
 *                                                          recipient"; a chat receives the whole message)
 *
 * The body is INBOX_ORCA_DOORBELL_BODY, on stdin (`--body-file -`, Orca 1.4.265 and later). `--type status`: in Orca's
 * source the type only labels the header, `--priority` adds a tag to it and `--payload` a line, and the reply line is
 * left out only for Orca's own senders, so this is the plainest mail an outside sender can send. `--from` names the
 * Inbox: with no Orca identity (every `ORCA_` variable is stripped, `orcaChildEnv`) Orca would otherwise guess a
 * sender from the folder's terminals. Only a chat: Orca types no mail into a terminal agent.
 *
 *  - Orca is asked about a chat only when needed: once each time its session stops polling, and before a doorbell when
 *    a reply newly waits for that session (a store line for that session only: a delivery record or another
 *    session's write asks nothing). An answer stands for a while (`LOOK_FRESH_MS`, `LOOK_BACKOFF_MS` when the chat was
 *    not open), so a burst of writes asks once. On a timer only after a poll of a session with a rung reply waiting
 *    (`recheck`), once its polls stop.
 *  - The ring rule (`ring`): each waiting reply rings at most once per quiet spell (a poll ends the spell), at most
 *    ORCA_RINGS_PER_REPLY times in all, and never within ORCA_RING_GAP_MS of the chat's last doorbell or of the
 *    Inbox's start. A reply whose doorbell turn took nothing rings again when the chat next sleeps (a timer from its
 *    last poll, `recheck`); a chat that never polls is not rung twice for it.
 *  - Nothing is claimed or marked here: the reply reads as waiting for a session that is there until the mod takes it
 *    and says `delivered`, as any delivery does.
 *  - A refusal rang nothing: the chat reads as not there, so the reply waits with today's words, and a later look may
 *    ring for it. No answer in time: counted as rung.
 *  - A session the person turned off (`hold`, `orcaWakeHold`: by `plannotator inbox off`, or off as of the session's
 *    last poll, which is where Claude Code's `/plannotator-inbox off` shows) is not rung. A reply from a thread on a linked computer (`far`) rings
 *    as a local one does.
 *  - Orca closed, no `orca` here, a chat Orca no longer has, or one waiting on a permission in Orca's window: nothing
 *    is said by this wake (status null), so the session reads as ended as before.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { INBOX_ORCA_DOORBELL_BODY, INBOX_ORCA_DOORBELL_FROM, INBOX_ORCA_DOORBELL_SUBJECT, INBOX_SESSION_LIVE_MS, parseInboxOrcaChat } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { writeAgentFileAtomic } from "./agent-files";
import type { AgentEnvironment } from "./inbox-agents";
import { orcaAnswerOf, orcaChildEnv, orcaFor } from "./inbox-launch-orca";
import { noteOrcaOld, orcaUnknownCommandAnswer } from "./inbox-orca-version";

/** The host an Orca chat's Claude writes as: the mod's. */
const CLAUDE = "claude-code";
/** Who the mail is from, as Orca's chat shows it (Orca takes any handle for `--from` when no identity is injected). */
export const ORCA_WAKE_SENDER = INBOX_ORCA_DOORBELL_FROM;
/** The mail's subject: fixed, so nothing of the thread is on a command line. */
export const ORCA_WAKE_SUBJECT = INBOX_ORCA_DOORBELL_SUBJECT;
/** The mail's body: only a doorbell; the mod hands over the reply (INBOX_ORCA_DOORBELL_BODY). */
export const ORCA_WAKE_BODY = INBOX_ORCA_DOORBELL_BODY;
const LOOK_TIMEOUT_MS = 10_000;
const SEND_TIMEOUT_MS = 30_000;
/** Orca's word that a chat is open stands this long for a send (a burst of writes asks once). */
export const LOOK_FRESH_MS = 60_000;
/** Its word that it is not (or no answer): not asked again for a send this long, so a burst of writes asks once and a
 *  reply written just before Orca opens goes in with the next write; a new quiet spell asks at once. */
export const LOOK_BACKOFF_MS = 10_000;
/**
 * No doorbell to a chat within this long of its last one (its chat has the time to wake and its mod to poll, so a
 * burst of replies rings once) or of the Inbox's start (an awake chat's mod has the time to poll the new Inbox, so a
 * restart rings no chat that is awake). The time a session's polls stand for it being there.
 */
export const ORCA_RING_GAP_MS = INBOX_SESSION_LIVE_MS;
/** The most doorbells one waiting reply gets in all (one per quiet spell): a chat that wakes and sleeps without ever taking it is not rung for good. */
export const ORCA_RINGS_PER_REPLY = 3;
const CHATS_FILE = "orca-chats.json";
/** The most sessions the file keeps (the newest). */
const CHATS_MAX = 500;

/** `orca orchestration send` for one chat; the doorbell's body (ORCA_WAKE_BODY) goes on stdin. */
export function orcaWakeArgs(chat: string): string[] {
  return ["orchestration", "send", "--from", ORCA_WAKE_SENDER, "--to", `orca_session_id:${chat}`, "--type", "status", "--subject", ORCA_WAKE_SUBJECT, "--body-file", "-", "--json"];
}

/**
 * Whether `agent show`'s answer is a chat Orca has in a workspace now, with nothing there waiting on the person. Not
 * whether it is awake: Orca's `agent show` has no such field (a sleeping chat still lists its place with its last
 * state; a closed one lists none), so the sign that its Claude sleeps is the mod no longer polling. A place `blocked`
 * (a permission waits in Orca's window, as the probe of Orca 1.4.282 saw) takes no mail: it would only wait behind it.
 */
export function orcaChatOpenOf(result: unknown): boolean {
  const said = result as { kind?: unknown; places?: unknown } | null;
  return said?.kind === "chat" && Array.isArray(said.places) && said.places.length > 0 && !said.places.some((place: { state?: unknown } | null) => place?.state === "blocked");
}

/**
 * The wake's `hold`: a session the person turned the Inbox off for. `plannotator inbox off` (the sessions-off file), or
 * Claude Code's own `/plannotator-inbox off`, which only its polls carry: off as its last poll said, though its chat
 * sleeps since (`live.inboxOff` counts only a session that polls now). A later poll that says on lifts it.
 */
export function orcaWakeHold(offHold: (session: string) => boolean, live: { lastPollSaidOff: (session: string) => boolean }): (session: string) => boolean {
  return (session) => offHold(session) || live.lastPollSaidOff(session);
}

export interface InboxOrcaWake {
  /** Each Claude Code poll: the Orca chat it named, or null (none: not an Orca chat, or no longer). */
  noteChat(session: string, chat: string | null): void;
  /** The Orca chat a Claude Code session is, as its polls said; null when none did. */
  chatOf(session: string): string | null;
  /**
   * The Claude Code sessions whose polls said they are this Orca chat (a start that settles on it links the first):
   * the live one first (one that polls now, else the latest to say so; a chat's Claude can get a new session id).
   */
  sessionsOf(chat: string): string[];
  /** `alive` while the session no longer polls and Orca, last asked, has its chat open; null otherwise (as before). */
  status(session: string): "alive" | null;
  sweep(): Promise<void>;
  stop(): void;
}

export function createInboxOrcaWake(options: {
  store: InboxStore;
  /** Every Inbox's new lines (multiple Inboxes, shared/inbox/stores.ts); `store`'s own by default. */
  feed?: Pick<InboxStore, "subscribe">;
  environment: AgentEnvironment;
  /** Whether the session's own connection polls now: the mod then delivers it itself. */
  polls: (session: string) => boolean;
  /** An item not to hand at all (a steps-only Tidy wake once steps are off). */
  skip?: (item: InboxMessage, session: string) => boolean;
  /** A session never to ring: the person turned the Inbox off for it (`inboxOffHold`). */
  hold?: (session: string) => boolean;
  /**
   * The replies a linked computer handed a session here from a thread there (inbox-far-wakes.ts): the ids its mod
   * gets them as, and a signal when one comes. Its poll hands them over as it hands the local ones.
   */
  far?: { idsFor: (session: string) => string[]; onWake: (listener: (session: string) => void) => () => void };
  /**
   * The `orca` to run and its env: the one a start in Orca runs (the Inbox's launch: the person's login PATH, the Mac
   * app's own command). When it has none (or there is no such option), the one found in `environment`.
   */
  orcaCall?: () => Promise<{ command: string; env: Record<string, string> } | null>;
  now?: () => number;
  log?: (line: string) => void;
  sendTimeoutMs?: number;
  /** How long after a poll a rung reply that still waits is looked at again (`recheck`; a test shortens it). */
  recheckMs?: number;
}): InboxOrcaWake {
  const { store, environment } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => void process.stderr.write(`Inbox: ${line}\n`));
  let stopped = false;

  // ── Which chat each session is, kept across restarts ──
  const file = join(store.dir, CHATS_FILE);
  const chats = new Map<string, string>();
  /** When each session's poll last named its chat (this run only; the file's order stands in after a restart). */
  const seen = new Map<string, number>();
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { chats?: Record<string, unknown> };
    for (const [session, chat] of Object.entries(saved?.chats ?? {})) {
      const ok = parseInboxOrcaChat(chat);
      if (ok) chats.set(session, ok);
    }
  } catch {
    // None yet, or unreadable: learned again from the next polls.
  }
  const save = () => {
    try {
      const kept = [...chats].slice(-CHATS_MAX);
      // A temp file and a rename: a write cut short never leaves a file that forgets every chat.
      writeAgentFileAtomic(file, `${JSON.stringify({ v: 1, chats: Object.fromEntries(kept) })}\n`, 0o600, false);
    } catch {
      // Kept in memory; the file is only for a restart.
    }
  };

  // ── What Orca last said of each chat ──
  const looks = new Map<string, { open: boolean; at: number }>();
  const asking = new Map<string, Promise<boolean>>();
  /** The sessions not polling whose chat was asked about since they stopped. */
  const quiet = new Set<string>();
  type Call = { command: string; env: Record<string, string> };
  const orca = async (): Promise<Call | null> => {
    const started = options.orcaCall ? await options.orcaCall().catch(() => null) : null;
    if (started) return started;
    const command = orcaFor(environment, environment.platform);
    return command ? { command, env: orcaChildEnv(environment) } : null;
  };
  const run = (call: Call, args: string[], timeoutMs: number, stdin?: string) =>
    environment.run([call.command, ...args], { timeoutMs, env: call.env, cleanEnv: true, ...(stdin === undefined ? {} : { stdin }) });
  /** What Orca's answer to a newer command said of its age (Settings → Agents says to update an old one). */
  const noteAge = (call: Call, answer: ReturnType<typeof orcaAnswerOf>) => {
    if (answer?.ok === true) noteOrcaOld(call.command, false);
    else if (orcaUnknownCommandAnswer(answer)) noteOrcaOld(call.command, true);
  };
  const look = (chat: string): Promise<boolean> => {
    const pending = asking.get(chat);
    if (pending) return pending;
    const asked = (async () => {
      const call = await orca();
      let open = false;
      if (call) {
        const said = await run(call, ["agent", "show", `orca_session_id:${chat}`, "--json"], LOOK_TIMEOUT_MS).catch(() => null);
        const answer = said && !said.timedOut ? orcaAnswerOf(said.stdout) : null;
        noteAge(call, answer);
        open = answer?.ok === true && orcaChatOpenOf(answer.result);
      }
      looks.set(chat, { open, at: now() });
      return open;
    })().finally(() => asking.delete(chat));
    asking.set(chat, asked);
    return asked;
  };
  /** For a send: Orca's last word while it stands, else asked once. */
  const lookForSend = (chat: string): Promise<boolean> => {
    const last = looks.get(chat);
    if (last && now() - last.at <= (last.open ? LOOK_FRESH_MS : LOOK_BACKOFF_MS)) return Promise.resolve(last.open);
    return look(chat);
  };

  // ── What waits for a sleeping chat ──
  const wakesItem = (item: InboxMessage, session: string): boolean => {
    if (!store.isOwner(item, session)) return item.tags?.some((tag) => tag.session === session && tag.host === CLAUDE && tag.wakes) ?? false;
    if (item.to) return item.to.host === CLAUDE;
    const asked = item.reply_to ? store.message(item.reply_to) : null;
    return asked?.author.kind === "agent" && asked.author.host === CLAUDE;
  };
  /**
   * The ring rule: a waiting reply rings its sleeping chat at most once per quiet spell (a spell ends at the session's
   * next poll, `noteChat`), at most ORCA_RINGS_PER_REPLY times in all, and no doorbell goes to a chat within
   * ORCA_RING_GAP_MS of its last one or of the Inbox's start; one held back by that gap is tried once the gap ends.
   * So a reply whose doorbell turn took nothing rings again once the chat sleeps again (`recheck`: ORCA_RING_GAP_MS
   * and a second after its last poll, with or without an Inbox window open), a timeout never blocks a later reply, and
   * a chat that never polls is never rung twice for one reply.
   */
  /** Per session, this spell's: the waiting replies a doorbell was rung for. A poll drops the set (a new spell). */
  const rung = new Map<string, Set<string>>();
  /** Per session, how many doorbells each waiting reply has had (kept only while it waits). */
  const rings = new Map<string, Map<string, number>>();
  /** Per session, when its last doorbell went. */
  const lastRing = new Map<string, number>();
  /** Per session, the one timer that tries again once the gap ends. */
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  const startedAt = now();
  const inFlight = new Set<string>();
  const told = new Set<string>();

  const retryAt = (session: string, at: number) => {
    if (stopped || retries.has(session)) return;
    const timer = setTimeout(() => {
      retries.delete(session);
      queueSweep(session, "all");
    }, Math.max(0, at - now()));
    (timer as { unref?: () => void }).unref?.();
    retries.set(session, timer);
  };

  /** The delivery ids of what waits for `session` now (`items`: its pending replies, read here when not given). */
  const idsWaiting = (session: string, items = store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []): string[] => [
    ...items.flatMap((item) => (wakesItem(item, session) && !options.skip?.(item, session) ? [store.deliveryIdOf(item, session)] : [])),
    // A reply from a thread on a linked computer, handed this session (`far`): its delivery id is its command's.
    ...(options.far?.idsFor(session) ?? []),
  ];
  /** Per session, the timer that looks again once its polls stop (`recheck`). */
  const rechecks = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * A poll while a reply rung for this session still may ring: once its polls no longer stand for it (the chat slept
   * again), the replies are looked at again, though no window reads the session and nothing new is written.
   */
  const recheck = (session: string) => {
    if (stopped || ![...(rings.get(session)?.values() ?? [])].some((count) => count < ORCA_RINGS_PER_REPLY)) return;
    clearTimeout(rechecks.get(session));
    const timer = setTimeout(() => {
      rechecks.delete(session);
      if (!options.polls(session)) return queueSweep(session, "all");
      // Still polling (a poll held open): what it took is forgotten, and what still waits is looked at again later.
      const waiting = new Set(idsWaiting(session));
      const counts = rings.get(session);
      for (const id of counts?.keys() ?? []) if (!waiting.has(id)) counts!.delete(id);
      recheck(session);
    }, options.recheckMs ?? ORCA_RING_GAP_MS + 1_000);
    (timer as { unref?: () => void }).unref?.();
    rechecks.set(session, timer);
  };

  /** One doorbell for the replies that wait for this sleeping chat (their delivery ids), by the ring rule above. */
  const ring = async (session: string, chat: string, ids: string[]): Promise<void> => {
    // Only what still waits is remembered.
    const had = rung.get(session) ?? new Set<string>();
    const marks = new Set(ids.filter((id) => had.has(id)));
    rung.set(session, marks);
    const counted = rings.get(session) ?? new Map<string, number>();
    const counts = new Map(ids.flatMap((id) => (counted.has(id) ? [[id, counted.get(id)!] as const] : [])));
    rings.set(session, counts);
    // Not rung for this spell, not rung out, and not the mod's already (a process that still runs, or one that took it before a restart).
    const fresh = ids.filter((id) => !marks.has(id) && (counts.get(id) ?? 0) < ORCA_RINGS_PER_REPLY && !inboxClaimDirs(store.dir, id, session).some((dir) => existsSync(dir)));
    if (fresh.length === 0 || inFlight.has(session)) return;
    // After a start, every chat first has the time a mod takes to poll; after a doorbell, the time its chat takes to wake.
    const due = Math.max(startedAt, lastRing.get(session) ?? Number.NEGATIVE_INFINITY) + ORCA_RING_GAP_MS;
    if (now() < due) return retryAt(session, due);
    const open = await lookForSend(chat);
    if (!open || stopped || options.polls(session) || options.hold?.(session)) return;
    const call = await orca();
    if (!call) return;
    inFlight.add(session);
    lastRing.set(session, now());
    const said = await run(call, orcaWakeArgs(chat), options.sendTimeoutMs ?? SEND_TIMEOUT_MS, ORCA_WAKE_BODY).catch(() => null);
    inFlight.delete(session);
    const answer = said && !said.timedOut ? orcaAnswerOf(said.stdout) : null;
    noteAge(call, answer);
    if (answer?.ok === false) {
      // Orca said no: nothing rang. The chat reads as not there, so the reply waits as for any ended session.
      looks.set(chat, { open: false, at: now() });
      if (!told.has(chat)) log(`Orca didn't take the Inbox's wake for its chat ${chat} (${answer.code || "no code"}); the reply waits in the Inbox.`);
      told.add(chat);
      return;
    }
    for (const id of fresh) counts.set(id, (counts.get(id) ?? 0) + 1);
    // Marked for this spell only if no poll began a new one while it went (then the next quiet spell rings it again).
    if (rung.get(session) === marks) for (const id of fresh) marks.add(id);
    else recheck(session);
    if (answer?.ok !== true) log(`orca orchestration send for chat ${chat} ${said?.timedOut ? "ran out of time" : "did not say it went"}; it is not sent again for these replies before the chat polls.`);
  };

  // ── Which sessions to sweep: each with the messages whose lines asked for it ("all": every reply waiting) ──
  const queue = new Map<string, Set<string> | "all">();
  const sweepOnce = async (take: Map<string, Set<string> | "all">) => {
    // A session the person turned off (`hold`: off as its last poll said, or by `plannotator inbox off`) is not rung: what waits for it waits.
    const asleep = new Set([...take.keys()].filter((session) => chats.has(session) && !options.polls(session) && !options.hold?.(session)));
    if (asleep.size === 0) return;
    const local = store.pendingRepliesFor(asleep, { tags: true });
    for (const session of asleep) {
      const items = local.get(session) ?? [];
      const chat = chats.get(session);
      const asked = take.get(session);
      // A line for a message that no longer waits (its delivery record, a handover) asks Orca nothing.
      if (!chat || !asked || (asked !== "all" && !items.some((item) => asked.has(item.id)))) continue;
      if (stopped || options.polls(session) || options.hold?.(session)) continue;
      await ring(session, chat, idsWaiting(session, items));
    }
  };
  let sweeping: Promise<void> | null = null;
  const drain = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    // Nothing queued: the loop below would end before `??=` stores it, and `sweeping` would then hold a done sweep for good.
    if (queue.size === 0) return sweeping ?? Promise.resolve();
    sweeping ??= (async () => {
      try {
        while (queue.size > 0 && !stopped) {
          const take = new Map(queue);
          queue.clear();
          await sweepOnce(take);
        }
      } catch (error) {
        log(`the Orca wake could not run: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  };
  const enqueue = (session: string, messageId: string | "all") => {
    const had = queue.get(session);
    if (messageId === "all" || had === "all") queue.set(session, "all");
    else queue.set(session, (had ?? new Set<string>()).add(messageId));
  };
  /** Every session the wake knows (a restart, a test): each reply waiting for a sleeping chat. */
  const sweep = (): Promise<void> => {
    for (const session of chats.keys()) enqueue(session, "all");
    return drain();
  };

  let queued = false;
  const queueSweep = (session: string, messageId: string | "all") => {
    if (stopped || !chats.has(session)) return;
    enqueue(session, messageId);
    if (queued || sweeping) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      void drain();
    }, 0);
  };
  // A person's line asks only for the sleeping chat sessions it is for: its addressee (or the agent it answers) and
  // the sessions it tags. Every other write (another host's, another session's) runs nothing.
  const unsubscribe = (options.feed ?? store).subscribe((line) => {
    if (line.kind !== "message" || chats.size === 0) return;
    const message = line.record as InboxMessage;
    if (message.author.kind !== "person") return;
    const asked = !message.to && message.reply_to ? store.message(message.reply_to) : null;
    const owner = message.to?.session ?? (asked?.author.kind === "agent" ? asked.author.session : undefined);
    for (const session of new Set([owner, ...(message.tags ?? []).map((tag) => tag.session)])) {
      if (session && chats.has(session) && !options.polls(session)) queueSweep(session, message.id);
    }
  });
  // A linked computer handed one of these sessions a reply from a thread there.
  const unsubscribeFar = options.far?.onWake((session) => {
    if (chats.has(session) && !options.polls(session)) queueSweep(session, "all");
  });
  // What waited across a restart: looked at once every chat has had the time to poll this Inbox (the ring rule's gap).
  if (chats.size > 0) {
    for (const session of chats.keys()) queueSweep(session, "all");
  }

  return {
    noteChat(session, chat) {
      quiet.delete(session);
      // A poll: the chat is awake, its mod takes what waits, and this quiet spell is over.
      rung.delete(session);
      if (chat === null) {
        seen.delete(session);
        if (chats.delete(session)) save();
        return;
      }
      seen.set(session, now());
      recheck(session);
      if (chats.get(session) === chat) return;
      chats.delete(session);
      chats.set(session, chat);
      save();
    },
    chatOf: (session) => chats.get(session) ?? null,
    sessionsOf: (chat) =>
      [...chats]
        .flatMap(([session, its]) => (its === chat ? [session] : []))
        .reverse()
        .sort((a, b) => Number(options.polls(b)) - Number(options.polls(a)) || (seen.get(b) ?? -1) - (seen.get(a) ?? -1)),
    status(session) {
      const chat = chats.get(session);
      if (!chat || stopped) return null;
      if (options.polls(session)) {
        quiet.delete(session);
        return null;
      }
      // Asked once each time it stops polling (and at the first read after a restart), then a send asks again.
      if (!quiet.has(session)) {
        quiet.add(session);
        void look(chat).then((open) => {
          if (open) queueSweep(session, "all");
        });
      }
      return looks.get(chat)?.open ? "alive" : null;
    },
    sweep,
    stop() {
      stopped = true;
      unsubscribe();
      unsubscribeFar?.();
      for (const timer of [...retries.values(), ...rechecks.values()]) clearTimeout(timer);
      retries.clear();
      rechecks.clear();
    },
  };
}
