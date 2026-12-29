/**
 * Where the person's latest sent item is: the one rule behind the line under
 * their reply in the thread (packages/inbox/deliveryLine.ts) and the glyph on
 * the list row (`InboxListRow.delivery`, approval "inbox-row-delivery",
 * "Ticks"), so a row and its thread never disagree. Pure, browser-safe.
 */

import { isAgentAuthor, isPersonAuthor } from "./inbox-author";
import { isInboxPermissionSession } from "./inbox-permission";
import { inboxRemovedNow, type RemovalMessage } from "./inbox-removed";
import type { InboxT3WaitReason } from "./inbox-t3";

/**
 * How long a reply (a message, a Re-ask note) waits on a busy session before it
 * goes into the running turn by itself, exactly as if the person pressed Send
 * now (owner approval "inbox-busy-agent-reply", 2026-10-21). Only where Send
 * now is possible (the session's connection says `send_now`). The server
 * marks it (`deliver_now_by: "auto"`). Measured from the first time the
 * server saw that session busy, with Send now possible, while the item waited
 * for it (not from `created_at`: a reply left for an ended session, or a
 * message moved to another session, starts the wait when its session is
 * busy). The clock lives in the server's memory, so an Inbox restart or the
 * session going away starts it again: the wait is never shorter.
 */
export const INBOX_AUTO_SEND_AFTER_MS = 5 * 60_000;

/**
 * Whether the note that carries a 👍 Looks good goes into a running turn by
 * itself after the wait, like a reply. False, the owner's decision
 * (2026-10-21, approval "inbox-busy-agent-reply": "a thumbs-up isn't worth
 * interrupting a turn"): a 👍 waits for the turn to end, in the server's
 * marking and in every line that says what happens next. The one switch.
 */
export const INBOX_AUTO_SEND_ACK_NOTES = false;

/**
 * How long a reply reads "Sending to X…" (its session idle, or Send now pressed) before the line says how long it has
 * waited instead: "Undelivered N min · X has not taken it yet" (the owner's report, 2026-12-10: an idle session did not
 * take a reply for 36 minutes, and the line said Sending the whole time). The same minute as the connections'
 * `INBOX_UNDELIVERED_AFTER_MS`.
 */
export const INBOX_SENDING_FOR_MS = 60_000;

/** A wait on a session that should take the item now (`sending`), past `INBOX_SENDING_FOR_MS` at `now`. */
export function inboxNotTakenYet(wait: { sending?: { from: string } } | null | undefined, now: number): boolean {
  if (!wait?.sending) return false;
  const from = Date.parse(wait.sending.from);
  return Number.isFinite(from) && now - from >= INBOX_SENDING_FOR_MS;
}

/** Who asked for an item to go into the running turn: the person's Send now, or the Inbox after the wait. */
export type InboxDeliverNowBy = "person" | "auto";

/** delivered ✓✓, not delivered (a warning), saved ✓ (an agent reads it later), queued (a clock), sending (dots). */
export type InboxDeliveryState = "delivered" | "undelivered" | "saved" | "queued" | "sending";

/**
 * Which case of the rule decided the state, so a client words it exactly as
 * the thread does: `delivered`, `undelivered` (the addressed session stopped
 * before it took it), `stuck` (not delivered: its session's connection took
 * it and stopped mid-delivery, so that session never gets it), `no_turn` (not delivered: Claude Code took it and
 * started no turn for it; Try again sends it again), `ended` (saved: the session that asked has ended),
 * `reads` (saved: an agent that reads the thread), `sending_now` (Send now
 * pressed), `working` (queued: its session is in a turn), `idle` (sending:
 * the session is idle, the turn goes now), `away` (queued: its session does
 * not poll now), `next_turn` (queued: the Inbox does not know the session's
 * state), `ack_pending` (a 👍 inside its Undo window), `stopped` (queued:
 * Claude Code refused it after the person stopped that session, and holds it
 * until they type there; #2780, approval "inbox-stopped-reply"), `link`
 * (saved: an agy CLI conversation that has not handed its agent API over yet,
 * so nothing wakes it until its agent runs the connection's `link_command`).
 */
export type InboxDeliveryReason =
  | "delivered"
  | "undelivered"
  | "stuck"
  | "no_turn"
  | "ended"
  | "reads"
  | "sending_now"
  | "working"
  | "idle"
  | "away"
  | "next_turn"
  | "ack_pending"
  | "stopped"
  | "inbox_off"
  | "handed"
  | "link";

/** How the session the item goes to is connected now: the fields the rule reads. */
export interface InboxDeliveryConnection {
  /** A turn runs now; null when the connection does not say. */
  busy: boolean | null;
  /** Its connection can deliver into a running turn. */
  send_now: boolean;
  /** Claude Code refused a reply and holds the session's replies until the person types there (`held`). Absent: no. */
  held?: boolean;
  inbox_off?: boolean;
  polls?: boolean;
  /** An agy CLI conversation not handed over yet: the command its agent runs once (`plannotator inbox antigravity`). Absent: none. */
  link_command?: string;
}

export interface InboxDeliveryInput {
  /** It reached the session (or an agent read it). */
  delivered: boolean;
  /** A message addressed to a session that stopped before it took it (after the asker grace). */
  undelivered: boolean;
  /** Its session's connection took it and stopped while delivering it: that session never gets it. Absent: no. */
  stuck?: boolean;
  /** Claude Code took it and started no turn for it (the sessions route's `asker.no_turn`). Absent: no. */
  noTurn?: boolean;
  handed?: boolean;
  /**
   * The T3 wake found no way in for it now and said why (`t3_wait`), or T3 holds it (`t3_queued`): it waits on T3, whatever the session's last
   * poll says (a T3 that quit took its Claude with it while that poll still reads as live). Absent: no.
   */
  waitsOnT3?: boolean;
  /** The session that asked has ended (a reply). */
  askerEnded: boolean;
  /** The session it goes to is woken by its connection. */
  wakes: boolean;
  /** The person pressed Send now (`deliver_now_at`). */
  sendingNow: boolean;
  /** Undefined: not known (not read yet, an older Inbox); null: it does not poll now. */
  connection: InboxDeliveryConnection | null | undefined;
  /**
   * When it began to wait on a busy session (the server's clock; after the
   * mark, the item's `wait_started_at`). Absent: no wait is shown.
   */
  waitingSince?: string | null;
  /**
   * When the clock toward going in by itself started: the first time the
   * server saw the session busy with Send now possible while it waited.
   * Absent: it does not go in by itself (yet).
   */
  autoSince?: string | null;
  /**
   * Since when its session should take it now (the server's clock: seen idle, not held, Inbox on). Its "Sending"
   * minute counts from the later of this, the wait's start and a Send now press. Absent: from the wait's start.
   */
  sendingSince?: string | null;
  /**
   * Delivered after an automatic mark: whether it went into a running turn
   * (`delivery.into_turn`). False: it waited for the turn to end (the
   * session's own Ask question held it). Absent: not known.
   */
  intoTurn?: boolean | null;
  /** Who set `deliver_now_at`, kept after a failed attempt cleared it (`deliver_now_by`). */
  nowBy?: InboxDeliverNowBy | null;
  /** When it was asked to go now (`deliver_now_at`). */
  nowAt?: string | null;
  /** The server's wait before it goes in by itself (`INBOX_AUTO_SEND_AFTER_MS`); absent or null: never (an older Inbox). */
  autoSendAfterMs?: number | null;
  /** The clock a "Sending" past `INBOX_SENDING_FOR_MS` is read at (ms); default `Date.now()`. */
  now?: number;
}

export interface InboxDeliveryDecision {
  state: InboxDeliveryState;
  reason: InboxDeliveryReason;
  /** Offer Send now: the session works and its connection can take the item mid-turn. */
  sendNow: boolean;
  /**
   * `reason: "working"`: it waits on a busy session ("Undelivered N min"),
   * since `waitingSince`; `steerable`: its connection can put it into the
   * running turn (the badge is blue, else grey: it cannot go in sooner);
   * `autoSendAt`: when it goes in by itself, null when it will not (the
   * connection cannot, or an automatic attempt already ran).
   * `reason: "idle"` or `"sending_now"` with the server's clock: `sending`,
   * since when it reads "Sending" (`from`: the clock's start, or the Send now
   * press) and whether Send now was pressed (`now`); past
   * `INBOX_SENDING_FOR_MS` the state is queued and the line "Undelivered N
   * min · X has not taken it yet" (`inboxNotTakenYet`).
   */
  wait?: { since: string; steerable: boolean; autoSendAt: string | null; sending?: { from: string; now: boolean } };
  /** It went (or is going) into the turn by itself, after this many whole minutes. */
  autoAfterMin?: number;
  /** Delivered after an automatic mark, but at the end of the turn (not into it). */
  turnEnded?: boolean;
}

export function inboxDeliveryState(input: InboxDeliveryInput): InboxDeliveryDecision {
  const no = { sendNow: false };
  // Went (or is going) in by itself: the line says so once it is delivered. Only when it went into the
  // running turn: one the session's own Ask question held waited for the turn to end, and says that.
  const marked = input.nowBy === "auto" && !!input.nowAt && !!input.waitingSince;
  const auto = marked && input.intoTurn !== false ? { autoAfterMin: wholeMinutes(input.waitingSince!, input.nowAt!) } : {};
  if (input.delivered) return { state: "delivered", reason: "delivered", ...no, ...auto, ...(marked && input.intoTurn === false ? { turnEnded: true } : {}) };
  if (input.stuck) return { state: "undelivered", reason: "stuck", ...no };
  if (input.noTurn) return { state: "undelivered", reason: "no_turn", ...no };
  if (input.undelivered) return { state: "undelivered", reason: "undelivered", ...no };
  if (input.handed) return { state: "queued", reason: "handed", ...no };
  // Queued, never "Sending": the thread's line and the row then say it waits on T3 (approval "inbox-t3-reply-waiting-line").
  if (input.waitsOnT3) return { state: "queued", reason: "next_turn", ...no };
  if (input.askerEnded) return { state: "saved", reason: "ended", ...no };
  // Nothing wakes it until its agent hands over, whatever the item said when it was sent: it waits, saved.
  if (input.connection?.link_command) return { state: "saved", reason: "link", ...no };
  if (!input.wakes || input.connection?.polls === true) return { state: "saved", reason: "reads", ...no };
  const connection = input.connection;
  // Its session does not poll now: it waits for the session to come back, whatever was pressed before.
  if (connection === null) return { state: "queued", reason: "away", ...no };
  // Claude Code holds this session's replies until the person types there (they stopped it): nothing goes in
  // before that, Send now included, so the line says so instead of Queued or Sending.
  if (connection?.held === true) return { state: "queued", reason: "stopped", ...no };
  if (connection?.inbox_off === true) return { state: "queued", reason: "inbox_off", ...no };
  // Pressed, and the session can take it now. While it cannot (its own Ask this session question holds
  // it), the item waits for the turn to end: it reads as queued.
  if (input.sendingNow && !(connection?.busy === true && !connection.send_now)) return { ...sending(input, "sending_now"), ...no, ...auto };
  if (connection?.busy === true) {
    const since = input.waitingSince ?? null;
    return {
      state: "queued",
      reason: "working",
      sendNow: connection.send_now && !input.sendingNow,
      ...(since ? { wait: { since, steerable: connection.send_now, autoSendAt: inboxAutoSendAt(input) } } : {}),
    };
  }
  if (connection?.busy === false) return { ...sending(input, "idle"), ...no };
  return { state: "queued", reason: "next_turn", ...no };
}

/**
 * "Sending" with a clock: its session should take it now (idle, or Send now pressed). With the server's clock
 * (`waitingSince`) it carries the wait, and past `INBOX_SENDING_FOR_MS` it is queued: the line says "Undelivered N
 * min · X has not taken it yet". That minute (`from`) counts from the latest of the wait's start, the session turning
 * idle (`sendingSince`: a reply that waited on a busy turn reads Sending for a minute after the turn ends) and a Send
 * now press; "Undelivered N min" still counts the whole wait. No clock (an older Inbox): Sending, as before.
 */
function sending(input: InboxDeliveryInput, reason: "idle" | "sending_now"): Pick<InboxDeliveryDecision, "state" | "reason" | "wait"> {
  const since = input.waitingSince ?? null;
  const from = latestIso([since, input.sendingSince, reason === "sending_now" ? input.nowAt : null]);
  if (!since || !from) return { state: "sending", reason };
  const wait = { since, steerable: false, autoSendAt: null, sending: { from, now: reason === "sending_now" } };
  return { state: inboxNotTakenYet(wait, input.now ?? Date.now()) ? "queued" : "sending", reason, wait };
}

/** The latest of some ISO times (unreadable and missing ones skipped), as given; null when none. */
function latestIso(times: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const time of times) if (time && Number.isFinite(Date.parse(time)) && (best === null || Date.parse(time) > Date.parse(best))) best = time;
  return best;
}

/**
 * When an item waiting on a busy session goes into its turn by itself: the
 * server's clock (`autoSince`, started when it first saw the session busy
 * with Send now possible) plus the wait, only while its connection can take
 * it mid-turn and no attempt ran yet (`deliver_now_by` set, by the person or
 * by an earlier automatic one, never twice). Null otherwise.
 */
export function inboxAutoSendAt(input: Pick<InboxDeliveryInput, "autoSince" | "nowBy" | "nowAt" | "sendingNow" | "connection" | "autoSendAfterMs">): string | null {
  const after = input.autoSendAfterMs;
  if (after == null || !(after >= 0) || !input.autoSince) return null;
  if (input.nowBy || input.nowAt || input.sendingNow) return null;
  if (input.connection?.busy !== true || !input.connection.send_now) return null;
  const start = Date.parse(input.autoSince);
  return Number.isFinite(start) ? new Date(start + after).toISOString() : null;
}

/** Whole minutes from one time to another (never below 0). */
export function wholeMinutes(from: string, to: string | number): number {
  const a = Date.parse(from);
  const b = typeof to === "number" ? to : Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 60_000));
}

/**
 * How long until it goes in by itself, as the line words it: whole minutes,
 * rounded up ("in 2 min" at 1:01 to 2:00 left), 0 under a minute, null when
 * the time has passed (the server marks it at its next look).
 */
export function inboxAutoSendInMinutes(autoSendAt: string, now: number): number | null {
  const at = Date.parse(autoSendAt);
  if (!Number.isFinite(at) || at <= now) return null;
  const left = at - now;
  return left < 60_000 ? 0 : Math.ceil(left / 60_000);
}

/** The question states a message holds, as the asking rule reads them. */
type AskingQuestionState = "open" | "picked" | "sent" | "closed" | "superseded" | "answered_in_reply";

/**
 * Whether a Send skips the questions it leaves unanswered, by default (no
 * choice made on the chip): never (approval "inbox-explicit-skip",
 * 2026-10-21). A question is skipped only when the person presses a Skip:
 * on its card, or "Skip them" on the chip for one Send. Kept, with its
 * arguments, for the callers that ask (the list row's delivery reads it).
 */
export function inboxDefaultSkip<M>(_messages: readonly M[], _statesOf: (message: M) => readonly AskingQuestionState[]): boolean {
  return false;
}

/**
 * An agent message sent with no session, no host, no name and no wake: what `plannotator inbox call` sends from a
 * shell that names no session and carries no agent's marker (a script, a hook, a cron job), or a raw MCP call naming
 * none of them. Nothing can be woken for it, and no session reads as its sender. A sender with any session id (a
 * stdio shim's `ses_…` included), or an agent's shell the CLI names (`inboxShellAgentOf`), is not one.
 */
export function inboxSessionlessSend(message: { author: { kind: string; host?: string | null; session?: string | null; name?: string | null }; wakes?: boolean }): boolean {
  return inboxScriptAuthor(message.author) && message.wakes !== true;
}

/**
 * An agent author with no session, no host and no name: the one the window names "Script" and draws a terminal for,
 * by the author alone, so a list row (which carries no `wakes`) and the thread name it alike. Routing reads
 * `inboxSessionlessSend`, which also asks that it was not sent through a waking connection (one always names its
 * session and host, so the two differ only for a record no connection writes).
 */
export function inboxScriptAuthor(author: { kind: string; host?: string | null; session?: string | null; name?: string | null } | null | undefined): boolean {
  return !!author && author.kind === "agent" && !author.session && !author.host && !author.name;
}

/**
 * A person's message that only its tagged agents get: it has no `to` and answers no agent message with a session, so
 * the store gives it no owner (`recipientOf` is null) and hands it to its tags alone. Swarm's Add an agent writes one:
 * it answers the person's own first message and tags the agent added. The thread names those agents as its "to" and
 * draws only their delivery lines, never the thread's first agent's; its row has no owner's delivery.
 */
export function inboxTagsOnly(
  message: { author: { kind: string }; to?: unknown; tags?: readonly unknown[] | null },
  answers: { author: { kind: string; session?: string | null } } | null | undefined,
): boolean {
  if (!isPersonAuthor(message.author) || message.to || (message.tags?.length ?? 0) === 0) return false;
  return !(answers?.author.kind === "agent" && answers.author.session);
}

/** What a person reads for a script's post (`inboxScriptAuthor`): the window, and the phone's push. Agents read "An agent". */
export const INBOX_SCRIPT_AUTHOR_NAME = "Script";

/** The author fields the words rule reads. */
type WordsAuthorMessage = { author: { kind: string; host?: string | null; session?: string | null; name?: string | null }; wakes?: boolean; scheduled_change?: unknown; super_event?: unknown; coordinator_guest?: boolean };

/**
 * The agent message a plain reply's words answer by default, one rule for the window's `wordsMessage`, the
 * phone's mirror and `inboxAskingMessage`: the latest agent message that is not a permission prompt's (`perm:…`)
 * and not a routine's change line. When that is a sessionless send (`inboxSessionlessSend`), the latest such
 * message that has a session instead (a script's post does not steal the thread), unless `answersItself` (the
 * person answered its own questions or action items in the draft) or no session wrote. A super thread's event
 * (`super_event`) is passed over the same way, so the next one never takes the words from the agent that answers there.
 * Another agent's message in a
 * coordinator's chat (`coordinator_guest`) is passed over the same way. Null when none is left.
 */
export function inboxWordsDefault<M extends WordsAuthorMessage>(messages: readonly M[], answersItself: (message: M) => boolean): M | null {
  // An agent the person removed from the thread is never the default (inbox-removed.ts): its messages are passed over.
  const out = inboxRemovedNow(messages as unknown as readonly RemovalMessage[]);
  const all = messages.filter((m) => m.author.kind === "agent" && !isInboxPermissionSession(m.author.session) && !m.scheduled_change && !(m.author.session && out.has(m.author.session)));
  const newest = all.at(-1);
  if (newest?.coordinator_guest && answersItself(newest)) return newest;
  const agents = all.filter((m) => !m.coordinator_guest);
  const latest = agents.at(-1);
  if (!latest) return null;
  if ((!inboxSessionlessSend(latest) && !latest.super_event) || answersItself(latest)) return latest;
  return agents.filter((m) => !!m.author.session).at(-1) ?? latest;
}

/**
 * The agent message whose session a Send with nothing riding on the latest
 * message reaches (the thread's `askingSessionOf` without words or files):
 * the last agent message a pick answers or, when the Send skips (`skip`),
 * an open question it skips; with none, the message the words would answer
 * (`inboxWordsDefault`, with `answersItself`: by default a pick on it), else
 * the latest agent message. Null when no agent wrote. One rule for the
 * thread's "the session that asked", the list row's delivery and the Send,
 * so the three name the same session.
 */
export function inboxAskingMessage<M extends WordsAuthorMessage>(
  messages: readonly M[],
  statesOf: (message: M) => readonly AskingQuestionState[],
  skip: boolean,
  answersItself: (message: M) => boolean = (message) => statesOf(message).includes("picked"),
): M | null {
  let latest: M | null = null;
  let answered: M | null = null;
  for (const message of messages) {
    if (!isAgentAuthor(message.author)) continue;
    latest = message;
    if (statesOf(message).some((state) => state === "picked" || (skip && state === "open"))) answered = message;
  }
  return answered ?? inboxWordsDefault(messages, answersItself) ?? latest;
}

/**
 * The delivery of the person's latest sent item in a thread, on its list row
 * (`InboxListRow.delivery`): a reply, a message the person addressed to a
 * session (a thread they started, a New message, a reply sent to another
 * session), or a 👍 Looks good the Inbox sent through. Computed by the
 * server from the store and the live sessions with `inboxDeliveryState`.
 */
export interface InboxRowDelivery {
  kind: "reply" | "message" | "ack";
  state: InboxDeliveryState;
  reason: InboxDeliveryReason;
  /** Send now is offered in the thread (the row never offers it). */
  send_now: boolean;
  /** The person's message (a reply or message), or the agent message the 👍 is on. */
  message_id: string;
  /** Settled by a read of another agent than the one it was for: that agent's host. */
  read_by?: string;
  /** Delivered at (`delivered`), else null. */
  at: string | null;
  /** Whom it goes to: the host of the session (null for an agent without one). */
  host: string | null;
  /** An MCP agent's own name, when the thread names it by that. */
  name: string | null;
  /** With `no_turn` or `stuck` for a message under later ones: every such message of the thread, `<message id> <session>`. Additive. */
  lost?: string[];
  /** It went to another session of the asker's own host ("Claude Code (another session)"). */
  another_session?: boolean;
  /**
   * It answers a script's post (`inboxSessionlessSend`): the window names its recipient "Script", as the thread's
   * line does. Absent otherwise and from an older Inbox. Additive.
   */
  script?: true;
  /** It answers a super thread's event with no agent to get it: the line says so, as the thread's does. Additive. */
  feed?: true;
  /**
   * `reason: "ended"`: the agent of the session that asked and has ended
   * (`inboxAskingMessage`), which the line names ("Saved for <it>. The
   * session that asked has ended…"). Absent otherwise.
   */
  asking?: { host: string | null; name: string | null };
  /**
   * `reason: "working"` (approval "inbox-busy-agent-reply"): it waits on a
   * busy session since then (the first time the server saw that session busy
   * while it waited), the row's "Undelivered N min". Absent otherwise
   * and from an older Inbox. Additive.
   */
  waiting_since?: string;
  /** With `waiting_since`: its connection can put it into the running turn (the badge is blue; grey otherwise). */
  steerable?: boolean;
  /** With `waiting_since`: when it goes into the running turn by itself; null when it will not. */
  auto_send_at?: string | null;
  /**
   * `reason: "idle"` or `"sending_now"` with `waiting_since`: since when it reads "Sending" (the session turned idle,
   * or Send now was pressed); a minute later, not taken, the row reads "Undelivered N min". Absent from an older Inbox.
   */
  sending_since?: string;
  /** It went (or is going) into the running turn by itself, after this many whole minutes of waiting. */
  auto_after_min?: number;
  /** Delivered after an automatic mark, but when the turn ended (the session's own Ask question held it). */
  turn_ended?: boolean;
  /** It waits on T3 (`waitsOnT3`): why, as the thread's line words it (`inboxT3WaitLine`). Absent otherwise. Additive. */
  t3_wait?: InboxT3WaitReason;
  /** T3 Code holds it behind the thread's running turn. Absent otherwise. Additive. */
  t3_queued?: true;
  /** Its session is gone, and it has this message or may have it (its queue, an unsure send), so Take back is refused. Additive. */
  may_have_gone?: boolean;
}
