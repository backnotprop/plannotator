/**
 * Tag an agent on another linked computer (the owner, 2026-11-24: "I need to be able to tag you in another agent's
 * thread on another computer"). This file is the tagged agent's own computer (A): the wakes a linked machine (B, the
 * thread's own computer) hands it for one of A's sessions, kept until that session's connection takes them.
 *
 * B pushes a wake through its outbox to A's door (`POST far-wake`, a machine's token only; inbox-far-tags.ts sends
 * it), with the command B would hand that session if it polled there: the same `tagged`, `added`, `handoff` fields,
 * so the connection words it with the same lines a local tag gets. A keeps it here (`inbox/far-wakes.jsonl`, 0600, one
 * snapshot per line, the last per key wins) and hands it with the session's next poll, after its own replies. When the
 * connection says it took it (`delivered`), A marks it delivered and tells B (`POST far-delivered`, held in A's outbox
 * as its own write), so the line under the person's reply reads delivered on every computer.
 *
 * A session here whose conversation was lost: what waits for it, and what B sends for it later, is the session's in its
 * place (`takerOf`, worked out on each read, nothing rewritten). B knows only the id it asked for, so each wake stays
 * kept under that one, a withdrawal finds it there, and B is told of the delivery under it (`asked_as`).
 *
 * Nothing of B's thread is kept but the wake itself: the agent reads the thread with read_thread (the far read,
 * inbox-far-read.ts) and answers with send_message's `reply_to` (inbox-mcp-far-reply.ts).
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxCloudWake } from "@plannotator/core/inbox-cloud";
import { SHIP_IT_REMINDER } from "@plannotator/core/inbox-pull-handoff";
import { INBOX_SESSION_ID_PATTERN, isInboxId, type InboxSlashOutcome, type InboxT3Held } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand, InboxWakeContext, InboxWakeReplyingTo } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxFarHolds } from "./inbox-far-holds";
import { createInboxFarSessions } from "./inbox-far-sessions";
import { OUTBOX_KEEP_NOTICE_MS } from "./inbox-outbox";

const COORDINATOR_KINDS = ["start", "send", "tell", "watch", "assistant", "switch", "answer", "plan", "made"] as const;
const SHIP_KINDS = ["watch", "stop", "remind", "done"] as const;
/**
 * Whose words a notice carries, as the thread's computer says beside the command (inbox-far-tags.ts `whoseNoteOf`): what
 * reaches and starts an agent there does so here too. A swarm member's say none, and stay out (inbox-far-host-wakes.ts).
 */
export type FarWhose = { by: "coordinator"; kind: (typeof COORDINATOR_KINDS)[number]; /** The session the note is addressed to: a switch starts no other. */ to?: string } | { by: "ship"; kind: (typeof SHIP_KINDS)[number] } | { by: "person" };

const oneOf = <T extends string>(kinds: readonly T[], value: unknown): T | undefined => kinds.find((kind) => kind === value);
const farWhose = (raw: unknown): FarWhose | null => {
  const { by, kind, to } = (raw && typeof raw === "object" ? raw : {}) as { by?: unknown; kind?: unknown; to?: unknown };
  if (by === "person") return { by };
  if (by === "coordinator") return ((known) => (known ? { by, kind: known, ...(typeof to === "string" && INBOX_SESSION_ID_PATTERN.test(to) ? { to } : {}) } : null))(oneOf(COORDINATOR_KINDS, kind));
  return by === "ship" ? ((known) => (known ? { by, kind: known } : null))(oneOf(SHIP_KINDS, kind)) : null;
};
/** A note that goes on to the session in place of a lost one, as on the thread's computer (store `moveFromLost`). */
const goesOnFromLost = (whose: FarWhose | undefined): boolean => (whose?.by === "coordinator" && whose.kind !== "switch") || (whose?.by === "ship" && whose.kind !== "stop" && whose.kind !== "done");

/** One wake a linked machine handed this Inbox for one of its sessions. */
export interface FarWake {
  v: 1;
  /** The thread's own machine (`ibx_…`). */
  machine: string;
  reply_id: string;
  thread_id: string;
  session: string;
  host: string | null;
  command: InboxReplyCommand;
  received_at: string;
  /** When its words were written, by the thread's computer. Absent: from an older one. */
  written_at?: string;
  /** The Inbox's own note there (its questions moved, Ship it is off): it starts no stopped agent, as on that computer. */
  starts_nothing?: true;
  /** Absent: the person's plain words, a swarm member's, or from an older computer. */
  whose?: FarWhose;
  delivered_at: string | null;
  /** Taken back on the thread's computer before the session took it. */
  withdrawn?: true;
  /** The session that took it in place of `session`, whose conversation was lost. */
  taken_by?: string;
  /** What became of its slash command, as that session said: kept for a computer that is linked again and told then. */
  slash?: InboxSlashOutcome;
  /** Never kept: the ids the thread's computer asked for, on a wake read as another session's (`session`). */
  asked_as?: string[];
  /** A cloud agent's wake here (inbox-cloud-wake.ts), as it stands: kept so a wake that went is never sent twice. */
  cloud_wake?: InboxCloudWake;
  /** What it waits on in T3 Code here, as the thread's computer was told. */
  t3_wait?: InboxT3Held;
  /**
   * Its session claimed it and will never deliver it, as the thread's computer was told: the person may move it there
   * since. That session gets it again only once that computer says it still does (`goesOn`).
   */
  stuck?: true;
  /** Its session read it there with read_thread: claimed and never delivered, it counts as taken. */
  read?: true;
  /** That computer took it: Not delivered there, so it is the person's to move, also once the two are unlinked. */
  stuck_told?: true;
  /** Taken back on the thread's computer while it was on its way in here: never sent again, and told when it is delivered. */
  taken_back?: true;
}

/** The most a far wake's body may be: what an outbox entry holds (256 KB) bounds it there already. */
const FAR_WAKE_BODY_MAX = 240 * 1024;
/** How long a delivered wake is kept (so a retried push answers it, and never wakes the session twice). */
export const DELIVERED_KEPT_MS = 7 * 24 * 60 * 60_000;
/**
 * How long a wake no session took is kept: as long as the outbox keeps what did not land. A session that comes back
 * later still gets the reply: the thread's computer sends its wake again with the next message there.
 */
const WAITING_KEPT_MS = OUTBOX_KEEP_NOTICE_MS;
const MACHINE_ID = /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/;

const keyOf = (machine: string, reply: string, session: string) => `${machine} ${reply} ${session}`;
const shortLine = (value: unknown, max: number): string | null => (typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value) ? value : null);
const flag = (value: unknown) => value === true;

/**
 * The command as this Inbox hands it on: only the fields a tag's, an Add's, a hand-off's or a plain reply's wake
 * reads, each checked, so a far machine's answer can never set a field this Inbox does not word (Send now, a Tidy,
 * a routine). Its link is this Inbox's own window's, which shows that machine's thread. Null when it does not read.
 */
export function farWakeCommand(raw: unknown, ids: { reply_id: string; thread_id: string }, threadUrl: string): InboxReplyCommand | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (c.type !== "reply" && c.type !== "message") return null;
  const stop = `${ids.reply_id}-stop`;
  if (c.id !== ids.reply_id && c.id !== stop) return null;
  if (c.thread_id !== ids.thread_id) return null;
  if (typeof c.body !== "string" || c.body.length > FAR_WAKE_BODY_MAX) return null;
  const subject = c.subject === null || c.subject === undefined ? null : shortLine(c.subject, 500);
  if (subject === null && c.subject !== null && c.subject !== undefined) return null;
  const replyTo = c.reply_to === null || c.reply_to === undefined ? null : isInboxId("msg", c.reply_to) ? c.reply_to : undefined;
  if (replyTo === undefined) return null;
  const named = (value: unknown) => shortLine(value, 80);
  const out: InboxReplyCommand = { type: c.type, id: c.id, thread_id: ids.thread_id, reply_to: replyTo, subject, body: c.body, url: threadUrl };
  const tagged = c.tagged as { owner?: unknown } | undefined;
  if (tagged && named(tagged.owner)) out.tagged = { owner: named(tagged.owner)! };
  if (flag(c.added)) out.added = true;
  const handoff = c.handoff as { from?: unknown; no_note?: unknown } | undefined;
  if (handoff && named(handoff.from)) out.handoff = { from: named(handoff.from)!, ...(flag(handoff.no_note) ? { no_note: true as const } : {}) };
  const away = c.handed_away as { to?: unknown } | undefined;
  if (away && named(away.to)) out.handed_away = { to: named(away.to)! };
  if (Array.isArray(c.also_tagged)) {
    const names = c.also_tagged.flatMap((n) => (named(n) ? [named(n)!] : [])).slice(0, 20);
    if (names.length > 0) out.also_tagged = names;
  }
  if (named(c.redirected_from)) out.redirected_from = named(c.redirected_from)!;
  if (flag(c.continues_thread)) out.continues_thread = true;
  if (flag(c.new_thread)) out.new_thread = true;
  if (flag(c.done_known)) out.done_known = true;
  // Send now on the thread's computer: this Inbox hands it into the running turn, as its own Send now.
  if (flag(c.now)) out.now = true;
  // Which of its words are the person's own, as the thread's computer told it: a reply that carries none goes in whole.
  if (out.now && typeof c.own === "string" && c.own.length <= FAR_WAKE_BODY_MAX) out.own = c.own;
  // The slash command the person's words are, which the Claude Code mod runs here.
  const slash = c.slash as Record<string, unknown> | null | undefined;
  if (slash && typeof slash.name === "string" && /^[\w.:-]{1,200}$/.test(slash.name) && typeof slash.args === "string" && typeof slash.body === "string") {
    out.slash = { name: slash.name, args: slash.args, body: slash.body };
  }
  // A notice with its own first line (a swarm's ghost thread, inbox-swarm-wake.ts): handed as a notice here too, never
  // as the person's reply. One line, as long as the thread's computer may make it.
  const notice = shortLine(c.notice, 300);
  if (flag(c.moved) && notice) {
    out.moved = true;
    out.notice = notice;
  }
  const context = farWakeContext(c.context);
  if (context) out.context = context;
  return out;
}

/** A note with no first line of its own (core `inboxNoticeOf`), Ship it's reminder aside: that one starts its agent. */
const startsNothing = (raw: unknown, command: InboxReplyCommand): boolean => flag((raw as { moved?: unknown }).moved) && !command.notice && !command.body.startsWith(SHIP_IT_REMINDER);

const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
const isoTime = (value: unknown): string | null => (typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null);

/** The wake's details line as the thread's computer counted it, each field checked; null when it does not read. */
function farWakeContext(raw: unknown): InboxWakeContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const messages = count(c.messages);
  const questions = count(c.open_questions);
  const actions = count(c.open_actions);
  if (messages === null || questions === null || actions === null) return null;
  const out: InboxWakeContext = { messages, open_questions: questions, open_actions: actions };
  if (isoTime(c.last_agent_at)) out.last_agent_at = isoTime(c.last_agent_at)!;
  const to = c.replying_to as Record<string, unknown> | undefined;
  if (to && typeof to === "object" && isInboxId("msg", to.id) && isoTime(to.at)) {
    const replying: InboxWakeReplyingTo = { id: to.id, at: isoTime(to.at)! };
    if (shortLine(to.quote, 400)) replying.quote = shortLine(to.quote, 400)!;
    if (count(to.questions) !== null) replying.questions = count(to.questions)!;
    if (count(to.actions) !== null) replying.actions = count(to.actions)!;
    out.replying_to = replying;
  }
  const line = typeof c.still_open_line === "string" && c.still_open_line.length <= 2_000 ? c.still_open_line : null;
  const at = count(c.still_open_at);
  if (line !== null && at !== null) Object.assign(out, { still_open_line: line, still_open_at: at });
  return out;
}

/** `hostOf`: the host this computer knows its own session by, for a wake whose sender does not know it. */
export function createInboxFarWakes(options: {
  dataDir: string;
  now?: () => Date;
  hostOf?: (session: string) => string | null;
  /** The session in place of one whose conversation was lost; null for any other. */
  inPlaceOf?: (session: string) => string | null;
  /** Whether the item `id` may have gone to `session` already: handed and not settled yet, or sent without learning if it went. */
  mayHaveGone?: (id: string, session: string) => "on_its_way" | "unsure" | null;
  /** Whether `session`'s connection claimed the item `id` and will never deliver it. */
  abandoned?: (session: string, id: string) => boolean;
  /** Take back is ending `session`'s agent: nothing waits for it meanwhile. */
  beingStopped?: (session: string) => boolean;
  /** A wake settled here by itself: its taker had the reply already, asked of it under another id. */
  onTaken?: (wake: FarWake) => void;
}) {
  const now = () => options.now?.() ?? new Date();
  const dir = join(options.dataDir, "inbox");
  const file = join(dir, "far-wakes.jsonl");
  const wakes = new Map<string, FarWake>();
  const listeners = new Set<(session: string) => void>();
  const sessions = createInboxFarSessions(dir, () => now().getTime());

  let lines = 0;
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      lines += 1;
      try {
        const wake = JSON.parse(line) as FarWake;
        if (wake && wake.v === 1 && typeof wake.machine === "string" && typeof wake.reply_id === "string" && typeof wake.session === "string") wakes.set(keyOf(wake.machine, wake.reply_id, wake.session), wake);
      } catch {
        // A torn last line: skipped.
      }
    }
  } catch {
    // No file yet: nothing was ever handed.
  }
  const at = now().getTime();
  for (const [key, wake] of wakes) {
    const old = wake.delivered_at ? at - Date.parse(wake.delivered_at) > DELIVERED_KEPT_MS : at - Date.parse(wake.received_at) > WAITING_KEPT_MS;
    if (old) wakes.delete(key);
  }
  // At open: one line per wake kept, written to a temp file and renamed over the old one (never a rewrite in place).
  if (lines > wakes.size) {
    try {
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, [...wakes.values()].map((wake) => `${JSON.stringify(wake)}\n`).join(""), { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // Not compacted this time: the lines still read the same.
    }
  }

  const saveAll = (list: readonly FarWake[]) => {
    if (list.length === 0) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(file, list.map((wake) => `${JSON.stringify(wake)}\n`).join(""), { mode: 0o600 });
    for (const wake of list) wakes.set(keyOf(wake.machine, wake.reply_id, wake.session), wake);
  };
  const save = (wake: FarWake) => saveAll([wake]);

  /** Who a kept wake is for now. One that may have gone to the lost session stays that one's, and so does a notice only it needed. */
  const takerOf = (wake: FarWake): string => {
    if (wake.delivered_at) return wake.taken_by ?? wake.session;
    if (wake.command.handed_away || (wake.command.moved && !goesOnFromLost(wake.whose))) return wake.session;
    const now = options.inPlaceOf?.(wake.session);
    return now && !options.mayHaveGone?.(wake.command.id, wake.session) ? now : wake.session;
  };
  /** The wake as its taker's. A new session has seen nothing of the thread: its first words there say so, where they don't already. */
  const asTaken = (wake: FarWake): FarWake => {
    const session = takerOf(wake);
    if (session === wake.session) return wake;
    const { command } = wake;
    const knows = command.tagged || command.added || command.handoff || command.new_thread || [...wakes.values()].some((w) => w.machine === wake.machine && w.thread_id === wake.thread_id && w.delivered_at && !w.withdrawn && takerOf(w) === session);
    return { ...wake, session, asked_as: [wake.session], ...(knows ? {} : { command: { ...command, continues_thread: true } }) };
  };
  const all = () => [...wakes.values()].map(asTaken);
  /** One reply can be asked of the lost session and of the one in its place: taken once, the other is delivered by that. */
  const tookAlready = (wake: FarWake): boolean => {
    const session = takerOf(wake);
    if (wake.delivered_at || ![...wakes.values()].some((w) => w !== wake && w.machine === wake.machine && w.reply_id === wake.reply_id && w.delivered_at && !w.withdrawn && takerOf(w) === session)) return false;
    const done: FarWake = { ...wake, delivered_at: now().toISOString(), ...(session === wake.session ? {} : { taken_by: session }) };
    save(done);
    options.onTaken?.(asTaken(done));
    return true;
  };

  const onItsWay = (wake: FarWake) => options.mayHaveGone?.(wake.command.id, takerOf(wake)) === "on_its_way";

  /** `POST far-wake` from `machine` (its token said so): kept once per reply and session. */
  const receive = (machine: string, body: Record<string, unknown>, threadUrl: (threadId: string) => string): { kept: boolean; had?: true; by?: string } => {
    if (!MACHINE_ID.test(machine)) throw new InboxError("validation_error", "machine: an ibx_ id.");
    const { reply_id, thread_id, session, host: said } = body;
    if (!isInboxId("msg", reply_id) || !isInboxId("msg", thread_id)) throw new InboxError("validation_error", "reply_id and thread_id: message ids.", { field: "reply_id" });
    if (typeof session !== "string" || !INBOX_SESSION_ID_PATTERN.test(session)) throw new InboxError("validation_error", "session: a session id.", { field: "session" });
    if (said !== null && said !== undefined && (typeof said !== "string" || said.length > 64)) throw new InboxError("validation_error", "host: a string.", { field: "host" });
    const host = said || (options.hostOf?.(session) ?? null);
    const key = keyOf(machine, reply_id, session);
    const known = wakes.get(key);
    // Taken back on the thread's computer before the session took it: it is not handed.
    if (body.withdrawn === true) {
      const holder = known && !known.delivered_at ? (holds.holder(asTaken(known)) ?? (onItsWay(known) ? { by: "handed" } : null)) : null;
      if (known && holder) {
        // Asked first (`ask`): it stays the agent's. Else it is taken back there already.
        if (body.ask !== true && !known.taken_back) save({ ...known, taken_back: true });
        return { kept: false, had: true, by: holder.by };
      }
      if (known && !known.delivered_at) save({ ...known, delivered_at: now().toISOString(), withdrawn: true });
      return { kept: false, ...(known?.delivered_at && !known.withdrawn ? { had: true as const } : {}) };
    }
    /** The wake as it is kept from now on; null when it is kept already. */
    const kept = (reply: string, item: Record<string, unknown>): FarWake | null => {
      const had = wakes.get(keyOf(machine, reply, session));
      const command = farWakeCommand(item.command, { reply_id: reply, thread_id }, threadUrl(thread_id));
      if (!command) throw new InboxError("validation_error", "command: a reply's wake.", { field: "command" });
      const whose = farWhose(item.whose);
      const marks = whose ? { whose } : startsNothing(item.command, command) ? { starts_nothing: true as const } : {};
      // Not taken back there after all: its agent gets it again.
      if (had && body.restores === true) {
        if (!had.withdrawn && !had.taken_back) return null;
        const { withdrawn, taken_back: _taken, stuck: _stuck, stuck_told: _told, whose: _whose, starts_nothing: _starts, ...wake } = had;
        return { ...wake, ...marks, command, delivered_at: withdrawn ? null : had.delivered_at };
      }
      // The same wake again (a retried push) is kept once; a newer one before the session took it (Send now) replaces it.
      if (had && (had.delivered_at || body.replaces !== true)) return null;
      return { v: 1, machine, reply_id: reply, thread_id, session, host, command, received_at: had?.received_at ?? now().toISOString(), ...(typeof item.written_at === "string" && Number.isFinite(Date.parse(item.written_at)) ? { written_at: item.written_at } : {}), ...marks, delivered_at: null };
    };
    if (body.earlier !== undefined && !Array.isArray(body.earlier)) throw new InboxError("validation_error", "earlier: a list of replies.", { field: "earlier" });
    // The older ones that wait too, in one write with this one: the session is never handed them without it. Not after it.
    const earlier = known?.delivered_at && !known.withdrawn ? [] : ((body.earlier ?? []) as Record<string, unknown>[]);
    const all = [...earlier, body].flatMap((item) => {
      if (!isInboxId("msg", item?.reply_id)) throw new InboxError("validation_error", "earlier: replies with their ids.", { field: "earlier" });
      return kept(item.reply_id, item) ?? [];
    });
    if (all.length === 0) return { kept: false };
    // Handed in their order in the thread, also when one was here before.
    const at = now().getTime();
    const inOrder = earlier.length === 0 ? all : all.map((wake, i) => ({ ...wake, received_at: new Date(at + i).toISOString() }));
    saveAll(inOrder);
    const waits = inOrder.filter((wake) => !tookAlready(wake));
    if (waits.length === 0) return { kept: false };
    const taker = takerOf(waits[0]!);
    sessions.note(taker, host);
    for (const listener of listeners) listener(taker);
    return { kept: true };
  };

  /** The linked computers' threads of `session`'s own that woke it, as far back as the file keeps them: not ones it was only tagged in. */
  const threadsOf = (session: string): { machine: string; thread_id: string }[] => all().filter((w) => w.session === session && !w.withdrawn && !w.command.tagged).map(({ machine, thread_id }) => ({ machine, thread_id }));
  /** Every linked computer's wake kept here for `session`, taken ones too. */
  const wakesOf = (session: string): FarWake[] => all().filter((w) => w.session === session && !w.withdrawn);
  /** What waits for `session`, oldest first. */
  const pendingFor = (session: string): FarWake[] => {
    if (options.beingStopped?.(session)) return [];
    for (const wake of [...wakes.values()]) if (!wake.delivered_at && takerOf(wake) === session) tookAlready(wake);
    const waits = all().filter((w) => !w.delivered_at && (!w.taken_back || onItsWay(w))).sort((a, b) => a.received_at.localeCompare(b.received_at));
    const own = waits.filter((w) => w.session === session);
    // One reply asked of the lost session and of the one in its place goes in once; none goes before one still on its way to the lost one.
    return own.filter((w, i) => {
      if (w.stuck) return false;
      const lost = w.asked_as?.[0];
      if (!lost) return true;
      const same = (other: FarWake) => other.machine === w.machine && other.reply_id === w.reply_id;
      if (own.some((other, at) => same(other) && (!other.asked_as || at < i))) return false;
      return !waits.slice(0, waits.indexOf(w)).some((before) => before.session === lost && before.machine === w.machine && before.thread_id === w.thread_id && options.mayHaveGone?.(before.command.id, lost) === "on_its_way");
    });
  };

  /** The session took the wake `id` (a reply id, or its stop notice's): marked here, with what it said of its command (`slashOf`); null when no far wake is that one. */
  const delivered = (session: string, id: string, slashOf?: (command: InboxReplyCommand) => InboxSlashOutcome | undefined): FarWake | null => {
    const reply = id.endsWith("-stop") ? id.slice(0, -"-stop".length) : id;
    const taken = [...wakes.values()].filter((w) => w.reply_id === reply && takerOf(w) === session);
    if (taken.length === 0) return null;
    const at = now().toISOString();
    const slash = slashOf?.(taken[0]!.command);
    for (const wake of taken) {
      if (!wake.delivered_at) save({ ...wake, delivered_at: at, ...(slash ? { slash } : {}), ...(wake.session === session ? {} : { taken_by: session }) });
      // Known only once its turn ended: added once.
      else if (slash && !wake.slash) save({ ...wake, slash });
    }
    const done = asTaken(wakes.get(keyOf(taken[0]!.machine, reply, taken[0]!.session))!);
    return taken.some((w) => w.session !== session) ? { ...done, asked_as: taken.map((w) => w.session) } : done;
  };

  /** The machine whose thread a message id this Inbox was handed belongs to (the reply's own, or its thread's). */
  const placeOf = (id: string): { machine: string; thread_id: string } | null => {
    for (const w of wakes.values()) if (w.reply_id === id || w.thread_id === id) return { machine: w.machine, thread_id: w.thread_id };
    return null;
  };

  /** The wakes of the reply (or its stop notice) `id`, for every session it went to; withdrawn and delivered ones too. */
  const find = (id: string): FarWake[] => {
    const reply = id.endsWith("-stop") ? id.slice(0, -"-stop".length) : id;
    return all().filter((w) => w.reply_id === reply);
  };

  const holds = createInboxFarHolds({ dir, find, abandoned: (session, id) => options.abandoned?.(session, id) === true, beingStopped: options.beingStopped, now: () => now().getTime() });

  /** A cloud agent's wake of `id` for `session` changed (inbox-cloud-wake.ts): kept on its far wake. */
  const recordCloudWake = (session: string, id: string, cloud: InboxCloudWake): FarWake | null => {
    const wake = [...wakes.values()].find((w) => w.reply_id === id.replace(/-stop$/, "") && w.session === session);
    if (!wake) return null;
    const next = { ...wake, cloud_wake: cloud };
    save(next);
    return next;
  };

  /** What `session`'s wake of `id` waits on in T3 Code changed: the wake and the sessions its computer asked for; null when nothing did. */
  const recordT3Wait = (session: string, id: string, wait: InboxT3Held | null): { wake: FarWake; asked: string[] } | null => {
    const changed = [...wakes.values()].filter((w) => w.reply_id === id && !w.delivered_at && takerOf(w) === session && (w.t3_wait ?? null) !== wait);
    for (const { t3_wait: _before, ...wake } of changed) save({ ...wake, ...(wait ? { t3_wait: wait } : {}) });
    return changed[0] ? { wake: changed[0], asked: changed.map((w) => w.session) } : null;
  };

  /** The kept wake `far` was read from. */
  const keptOf = (far: FarWake) => wakes.get(keyOf(far.machine, far.reply_id, far.asked_as?.[0] ?? far.session));

  /** `far`'s session claimed it and will never deliver it; `told`: the thread's computer knows. */
  const recordStuck = (far: FarWake, told = false): void => {
    const kept = keptOf(far);
    if (kept) save({ ...kept, stuck: true, ...(told ? { stuck_told: true } : {}) });
  };

  /** `session` read these messages of a thread on `machine`. */
  const noteRead = (session: string, machine: string, ids: readonly string[]): void =>
    saveAll([...wakes.values()].filter((w) => w.machine === machine && !w.delivered_at && !w.read && ids.includes(w.reply_id) && takerOf(w) === session).map((w) => ({ ...w, read: true })));

  /** `far`'s session is there again, and the thread's computer said whether the reply is still for it (`theirs`). */
  const goesOn = (far: FarWake, theirs: boolean): void => {
    const kept = keptOf(far);
    if (!kept?.stuck || kept.delivered_at) return;
    const { stuck: _before, stuck_told: _told, ...wake } = kept;
    save(theirs ? wake : { ...wake, delivered_at: now().toISOString(), withdrawn: true });
    for (const listener of listeners) listener(takerOf(wake));
  };

  /** `machine` is linked (again): what its replies wait on here is told to it anew. */
  const tellAgain = (machine: string): void => {
    for (const { t3_wait, ...wake } of [...wakes.values()]) {
      if (!t3_wait || wake.machine !== machine || wake.delivered_at) continue;
      save(wake);
      for (const listener of listeners) listener(takerOf(wake));
    }
  };

  /** What a session here took of `machine`'s replies, not taken back before. */
  const takenOf = (machine: string): FarWake[] => all().filter((w) => w.machine === machine && w.delivered_at && !w.withdrawn);

  /** Every session a wake waits for, with its host. */
  const waiting = (): FarWake[] => all().filter((w) => !w.delivered_at);

  return {
    receive,
    holds,
    /** `session` wrote in a linked computer's thread, from `folder`. */
    noteWriter: sessions.note,
    writer: sessions.get,
    /** Every session of `host` that wrote in a linked computer's thread or was handed a wake from one. */
    sessionsOf: (host: string): Set<string> => new Set([...sessions.ofHost(host), ...all().filter((w) => w.host === host).map((w) => w.session)]),
    pendingFor,
    threadsOf,
    wakesOf,
    delivered,
    placeOf,
    find,
    waiting,
    recordCloudWake,
    recordT3Wait,
    tellAgain,
    recordStuck,
    noteRead,
    goesOn,
    takenOf,
    /** Called with the session a new wake waits for (a held poll answers at once). */
    onWake: (listener: (session: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type InboxFarWakes = ReturnType<typeof createInboxFarWakes>;
