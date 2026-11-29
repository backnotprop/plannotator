/**
 * The Orca wake (#3869): the person's reply, message or tag for a Claude Code session that runs as an Orca chat goes
 * into that chat through Orca's own command while the session sleeps. Orca (orca.dev) runs a chat's Claude through the
 * Agent SDK and puts it to sleep between turns; the Claude Code mod in it then stops polling, and without this the
 * Inbox read the session as ended within a minute and the reply waited for a resume that never came.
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
 *    not open), so a burst of writes asks once. Never on a timer.
 *  - One doorbell per quiet spell (its mod then takes all that waits), and only for a reply no doorbell was rung for:
 *    a chat whose Claude does not take it is never rung in a loop; the reply then waits as for any session.
 *  - Nothing is claimed or marked here: the reply reads as waiting for a session that is there until the mod takes it
 *    and says `delivered`, as any delivery does.
 *  - A refusal rang nothing: the chat reads as not there, so the reply waits with today's words, and a later look may
 *    ring for it. No answer in time: not rung again for those replies.
 *  - Orca closed, no `orca` here, a chat Orca no longer has, or one waiting on a permission in Orca's window: nothing
 *    is said by this wake (status null), so the session reads as ended as before.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { INBOX_ORCA_DOORBELL_BODY, INBOX_ORCA_DOORBELL_FROM, INBOX_ORCA_DOORBELL_SUBJECT, parseInboxOrcaChat } from "@plannotator/shared/inbox/connection";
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
  environment: AgentEnvironment;
  /** Whether the session's own connection polls now: the mod then delivers it itself. */
  polls: (session: string) => boolean;
  /** An item not to hand at all (a steps-only Tidy wake once steps are off). */
  skip?: (item: InboxMessage, session: string) => boolean;
  /**
   * The `orca` to run and its env: the one a start in Orca runs (the Inbox's launch: the person's login PATH, the Mac
   * app's own command). When it has none (or there is no such option), the one found in `environment`.
   */
  orcaCall?: () => Promise<{ command: string; env: Record<string, string> } | null>;
  now?: () => number;
  log?: (line: string) => void;
  sendTimeoutMs?: number;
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
  /** Per session, the waiting replies a doorbell was rung for (kept only while they wait): each rings once. */
  const rung = new Map<string, Set<string>>();
  /** The sessions rung since they last polled: one doorbell wakes the chat, and its mod then takes all that waits. */
  const spell = new Set<string>();
  const inFlight = new Set<string>();
  const told = new Set<string>();

  /** One doorbell for the replies that newly wait for this sleeping chat (their delivery ids). */
  const ring = async (session: string, chat: string, ids: string[]): Promise<void> => {
    const had = rung.get(session) ?? new Set<string>();
    rung.set(session, new Set(ids.filter((id) => had.has(id))));
    // Not rung for yet, and not the mod's already (a process that still runs, or one that took it before a restart).
    const fresh = ids.filter((id) => !had.has(id) && !inboxClaimDirs(store.dir, id, session).some((dir) => existsSync(dir)));
    if (fresh.length === 0 || inFlight.has(session) || spell.has(session)) return;
    const open = await lookForSend(chat);
    if (!open || stopped || options.polls(session)) return;
    const call = await orca();
    if (!call) return;
    inFlight.add(session);
    // This quiet spell's doorbell from now: a poll while it goes (the chat woke) ends the spell.
    spell.add(session);
    const said = await run(call, orcaWakeArgs(chat), options.sendTimeoutMs ?? SEND_TIMEOUT_MS, ORCA_WAKE_BODY).catch(() => null);
    inFlight.delete(session);
    const answer = said && !said.timedOut ? orcaAnswerOf(said.stdout) : null;
    noteAge(call, answer);
    if (answer?.ok === false) {
      // Orca said no: nothing rang. The chat reads as not there, so the reply waits as for any ended session.
      spell.delete(session);
      looks.set(chat, { open: false, at: now() });
      if (!told.has(chat)) log(`Orca didn't take the Inbox's wake for its chat ${chat} (${answer.code || "no code"}); the reply waits in the Inbox.`);
      told.add(chat);
      return;
    }
    const marked = rung.get(session) ?? new Set<string>();
    for (const id of fresh) marked.add(id);
    rung.set(session, marked);
    // Rung, or no answer that says it was: not rung again for these; the mod takes them once its Claude wakes.
    if (answer?.ok !== true) log(`orca orchestration send for chat ${chat} ${said?.timedOut ? "ran out of time" : "did not say it went"}; it is not sent again for these replies.`);
  };

  // ── Which sessions to sweep: each with the messages whose lines asked for it ("all": every reply waiting) ──
  const queue = new Map<string, Set<string> | "all">();
  const sweepOnce = async (take: Map<string, Set<string> | "all">) => {
    const asleep = new Set([...take.keys()].filter((session) => chats.has(session) && !options.polls(session)));
    if (asleep.size === 0) return;
    for (const [session, items] of store.pendingRepliesFor(asleep, { tags: true })) {
      const chat = chats.get(session);
      const asked = take.get(session);
      // A line for a message that no longer waits (its delivery record, a handover) asks Orca nothing.
      if (!chat || !asked || (asked !== "all" && !items.some((item) => asked.has(item.id)))) continue;
      if (stopped || options.polls(session)) continue;
      const ids = items.flatMap((item) => (wakesItem(item, session) && !options.skip?.(item, session) ? [store.deliveryIdOf(item, session)] : []));
      await ring(session, chat, ids);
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
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message" || chats.size === 0) return;
    const message = line.record as InboxMessage;
    if (message.author.kind !== "person") return;
    const asked = !message.to && message.reply_to ? store.message(message.reply_to) : null;
    const owner = message.to?.session ?? (asked?.author.kind === "agent" ? asked.author.session : undefined);
    for (const session of new Set([owner, ...(message.tags ?? []).map((tag) => tag.session)])) {
      if (session && chats.has(session) && !options.polls(session)) queueSweep(session, message.id);
    }
  });
  if (chats.size > 0) {
    for (const session of chats.keys()) queueSweep(session, "all");
  }

  return {
    noteChat(session, chat) {
      quiet.delete(session);
      spell.delete(session);
      if (chat === null) {
        seen.delete(session);
        if (chats.delete(session)) save();
        return;
      }
      seen.set(session, now());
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
    },
  };
}
