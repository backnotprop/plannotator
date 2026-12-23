/**
 * What the usage report's day facts read of every message (packages/server/inbox-usage-facts.ts and
 * inbox-usage-keeping-up.ts), kept per UTC day as each message line is applied, so the day's facts read no message.
 * A day is `created_at`'s first ten characters, as the report reads it. Kept by `InboxMessageIndexes`;
 * `store-log/kept.test.ts` holds it to a fresh walk of every message.
 */
import { decisionRowOf, type DecisionFate } from "../../core/inbox-decision-rules";
import { isAgentAuthor, isInboxCoordinatorReply, isInboxNote, isPersonAuthor, type InboxLaunchRecord, type InboxMessage, type InboxQuestionRecord } from "@plannotator/core/inbox-types";
import { USAGE_MAX_DAYS_BACK } from "../../core/usage-metrics";
import type { DecisionDataInput } from "./decision-data";

export const usageDayOf = (iso: unknown): string => (typeof iso === "string" ? iso.slice(0, 10) : "");

const msOf = (iso: unknown): number | null => {
  if (typeof iso !== "string") return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

/** Whether a person's message is an answer they wrote (not a note the Inbox wrote, a reaction or a Re-ask press). */
export function usagePersonAnswer(m: InboxMessage): boolean {
  if (!isPersonAuthor(m.author) || isInboxNote(m) || isInboxCoordinatorReply(m)) return false;
  if ((m.reask?.length ?? 0) > 0) return false;
  return !m.skill_reaction;
}

/** A message as the day facts' question reads see it (`decisionRowOf`, keeping up's `settledAt`). */
export type UsageMessage = Pick<InboxMessage, "id" | "thread_id" | "created_at" | "author" | "taken_back_at" | "attachments" | "inline_images">;

export const usageMessageOf = (m: InboxMessage): UsageMessage => ({ id: m.id, thread_id: m.thread_id, created_at: m.created_at, author: m.author, taken_back_at: m.taken_back_at });

/**
 * One question as the day facts read it, from the question and the messages it names (asking, sent reply, replacing):
 * nothing in it depends on the day, so it is kept and worked out again only when one of those changes.
 */
export interface UsageQuestion {
  id: string;
  messageId: string;
  /** The asking message's thread and time (`Date.parse`), while that message exists. */
  thread: string | null;
  askedAt: number | null;
  /** The asking message's day while it is an agent's and not taken back (its "ask nothing" share). */
  agentDay: string | null;
  /** When it stopped waiting on the person (ms), Infinity while it waits, null when it never waited on them. */
  settled: number | null;
  /** The person's mark on an action item (ms). */
  markAt: number | null;
  /** Its Decision data row's fate, null for no row (`decisionRowOf`), and the row's times. */
  fate: DecisionFate | null;
  rowAsked: number;
  answered: number | null;
  took: boolean | null;
  /** A replaced one's replacing message's time. */
  replacedAt: number | null;
  /** Answered in the person's own words (an Other, a note or a written answer). */
  ownWords: boolean;
  /** Its row could not be worked out (a record without its parsed choices or holds-up): the day's facts fail on it, as they always did. */
  unreadable: boolean;
}

/** What the day facts read: the per-day counts, and the questions. */
export interface UsageDayInput {
  days: InboxUsageDays;
  /** The thread's earliest agent message (ms) on or before `day`, taken back ones left out; undefined for none. */
  firstAgentAt(threadId: string, day: string): number | undefined;
  /** The launched roots' launches (undefined for a root whose launch is gone). */
  launches(): Iterable<InboxLaunchRecord | undefined>;
  questions: Iterable<UsageQuestion>;
  reaskListedIds: (threadId: string) => ReadonlySet<string>;
}

const hasWords = (text: unknown): boolean => typeof text === "string" && text.trim() !== "";
/** The facts count no fate the archive decides (archived, open, picked unsent), nor a row's project. */
const noArchive = (): boolean => false;
const sameProject = (id: string) => id;

/**
 * When a question or action item stopped waiting on the person (ms), Infinity while it still waits, or null when it
 * never waited on them (not an agent's, taken back, unreadable).
 */
function settledAt(q: InboxQuestionRecord, byId: Pick<ReadonlyMap<string, UsageMessage>, "get">): number | null {
  const asked = byId.get(q.message_id);
  const askedAt = asked ? msOf(asked.created_at) : null;
  if (!asked || !isAgentAuthor(asked.author) || asked.taken_back_at || askedAt === null) return null;
  // Each way it can stop waiting, at its own moment; one whose moment cannot be read counts from when it was asked.
  const times: (number | null)[] = [];
  if (q.superseded_by) times.push(msOf(byId.get(q.superseded_by.message_id)?.created_at));
  if (q.set_aside) times.push(msOf(q.set_aside.at));
  if (q.answered_in_reply) times.push(msOf(q.answered_in_reply.at));
  if (q.action_result) times.push(msOf(q.action_result.person?.at) ?? msOf(q.action_result.at));
  if (q.answer && q.revision > 0 && q.sent_revision === q.revision) times.push(msOf(q.sent_reply_id ? byId.get(q.sent_reply_id)?.created_at : null) ?? msOf(q.picked_at));
  let at = Number.POSITIVE_INFINITY;
  for (const t of times) at = Math.min(at, t ?? askedAt);
  return at;
}

export function usageQuestionOf(q: InboxQuestionRecord, byId: Pick<ReadonlyMap<string, UsageMessage>, "get">): UsageQuestion {
  const asked = byId.get(q.message_id);
  let row: ReturnType<typeof decisionRowOf> = null;
  let unreadable = false;
  try {
    row = decisionRowOf(q, byId, sameProject, noArchive);
  } catch {
    unreadable = true;
  }
  const mark = q.action_result;
  const answer = q.answer;
  return {
    id: q.id,
    messageId: q.message_id,
    thread: asked ? asked.thread_id : null,
    askedAt: asked ? msOf(asked.created_at) : null,
    agentDay: asked && asked.author.kind === "agent" && !asked.taken_back_at ? usageDayOf(asked.created_at) : null,
    settled: settledAt(q, byId),
    markAt: mark ? (mark.by === "person" ? (mark.staged ? null : msOf(mark.at)) : msOf(mark.person?.at)) : null,
    fate: row ? row.fate : null,
    rowAsked: row ? row.asked_at : 0,
    answered: row ? row.answered_at : null,
    took: row ? row.took : null,
    replacedAt: row?.fate === "replaced" && q.superseded_by ? msOf(byId.get(q.superseded_by.message_id)?.created_at) : null,
    ownWords: hasWords(answer?.other) || hasWords(answer?.note) || hasWords(answer?.text),
    unreadable,
  };
}

/** Positive counts by key. */
class Tally {
  readonly counts = new Map<string, number>();

  add(key: string, by: number): void {
    const n = (this.counts.get(key) ?? 0) + by;
    if (n > 0) this.counts.set(key, n);
    else this.counts.delete(key);
  }

  get(key: string): number {
    return this.counts.get(key) ?? 0;
  }
}

function addIn(byDay: Map<string, Tally>, day: string, key: string, by: number): void {
  let tally = byDay.get(day);
  if (!tally) byDay.set(day, (tally = new Tally()));
  tally.add(key, by);
  if (tally.counts.size === 0) byDay.delete(day);
}

/** Not a string host: read as "other", as `usageAgentKind` reads one. */
export const USAGE_NO_HOST = "\u0000";

const nudged = (m: InboxMessage) => !!m.nudge && !m.nudge.from;
const runFailed = (m: InboxMessage) => !!(m.scheduled_run?.failed || m.scheduled_run?.skipped);
const reasks = (m: InboxMessage) => (m.reask?.length ?? 0) > 0 && isPersonAuthor(m.author);
const hostOf = (m: InboxMessage) => (m.author as { host?: unknown }).host;
const sessionOf = (m: InboxMessage) => (m.author as { session?: unknown }).session;
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);
/** A UTC time written out (`…T…Z`, not hour 24): its first ten characters are its UTC day, so days sort as times do. */
const utcWritten = (iso: string) => iso.length >= 20 && iso.charCodeAt(10) === 84 && iso.charCodeAt(iso.length - 1) === 90 && !(iso.charCodeAt(11) === 50 && iso.charCodeAt(12) === 52);

function sameKinds(a: InboxMessage["attachments"], b: InboxMessage["attachments"]): boolean {
  if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
  return !a || a.every((file, i) => file.kind === b![i]!.kind);
}

/** Every field the counts read is the same: a later line that changes none (most) costs nothing more. */
function sameUsage(a: InboxMessage, b: InboxMessage, since: string): boolean {
  if (
    !(
      a.created_at === b.created_at &&
      a.thread_id === b.thread_id &&
      (a.reply_to === null) === (b.reply_to === null) &&
      a.resolved_at === b.resolved_at &&
      !a.taken_back_at === !b.taken_back_at &&
      a.author.kind === b.author.kind &&
      reasks(a) === reasks(b) &&
      ((!a.launch && !b.launch) || JSON.stringify(a.launch) === JSON.stringify(b.launch))
    )
  )
    return false;
  // Before the counts' first day only the fields above count.
  if (utcWritten(a.created_at) && a.created_at < since) return true;
  return (
    hostOf(a) === hostOf(b) &&
    sessionOf(a) === sessionOf(b) &&
    sameKinds(a.attachments, b.attachments) &&
    nudged(a) === nudged(b) &&
    !a.scheduled_run === !b.scheduled_run &&
    runFailed(a) === runFailed(b) &&
    usagePersonAnswer(a) === usagePersonAnswer(b)
  );
}

/**
 * The first day the per-day counts keep, for a store opened at `now`: a report asks at most `USAGE_MAX_DAYS_BACK` days
 * back, and its idle count looks a week before that day. Older messages count only toward each root and each thread's
 * earliest agent message, so the start's replay spends little on them.
 */
export function usageCountsFrom(now: Date): string {
  return new Date(now.getTime() - (USAGE_MAX_DAYS_BACK + 8) * 86_400_000).toISOString().slice(0, 10);
}

export class InboxUsageDays {
  /** The first day counted per day (`usageCountsFrom`); "" counts every day. */
  private since = "";
  private sinceMs = Number.NEGATIVE_INFINITY;
  /** Roots by their archive's day, taken back or not. */
  private readonly archived = new Tally();
  /** The rest count messages not taken back with a day. Roots by day. */
  private readonly roots = new Tally();
  /** Per day, its threads (how many messages each). */
  private readonly threads = new Map<string, Tally>();
  /** Per day, agents' hosts (`USAGE_NO_HOST` for one that is not a string). */
  private readonly hosts = new Map<string, Tally>();
  /** Per day, agents' `${host}\0${session}`. */
  private readonly sessions = new Map<string, Tally>();
  /** Per day, attachments by kind ("" for one that is not a string). */
  private readonly attachments = new Map<string, Tally>();
  private readonly nudges = new Tally();
  private readonly runs = new Tally();
  private readonly failed = new Tally();
  private readonly agentMessages = new Tally();
  /** Per day, per thread, the times of the person's answers written in reply (`usagePersonAnswer`). */
  private readonly replies = new Map<string, Map<string, number[]>>();
  /** Each root: its thread, its day and its archive's day ("" for none). */
  private readonly rootDays = new Map<string, { thread: string; day: string; resolved: string }>();
  /** Per thread, its earliest agent message (ms) from `since` on; null when a later line took that one away (read the thread). */
  private readonly firstAgent = new Map<string, number | null>();
  /** Per thread, its agents' messages before `since`. */
  private readonly oldAgents = new Tally();
  /** Each message's launch, taken back or not. */
  private readonly launchOf = new Map<string, InboxLaunchRecord>();
  /** Per thread, the person's Re-ask notes, taken back or not: a thread with none has no question to ask again. */
  private readonly reaskNotes = new Tally();

  /** The last day read, so the many messages of one day hold one string. */
  private lastDay = "";

  private dayOf(iso: unknown): string {
    const day = usageDayOf(iso);
    if (day === this.lastDay) return this.lastDay;
    this.lastDay = day;
    return day;
  }

  /** Set before any message is counted (the store's load). */
  countFrom(day: string): void {
    this.since = day;
    this.sinceMs = day ? Date.parse(`${day}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
  }

  get countsFrom(): string {
    return this.since;
  }

  message(prev: InboxMessage | undefined, next: InboxMessage): void {
    if (prev && sameUsage(prev, next, this.since)) return;
    if (prev) this.count(prev, -1);
    this.count(next, 1);
  }

  /** A message moved between threads of which only one is counted yet: that side alone. */
  moved(prev: InboxMessage | undefined, next: InboxMessage | undefined): void {
    if (prev) this.count(prev, -1);
    if (next) this.count(next, 1);
  }

  private count(m: InboxMessage, by: 1 | -1): void {
    const root = m.reply_to === null;
    if (m.launch) {
      if (by > 0) this.launchOf.set(m.id, m.launch);
      else this.launchOf.delete(m.id);
    }
    if (reasks(m)) this.reaskNotes.add(m.thread_id, by);
    const created = m.created_at;
    // Written before the first day counted: only a root open or archived since, and the thread's agent messages.
    if (typeof created === "string" && utcWritten(created) && created < this.since) {
      if (root) {
        const resolved = this.dayOf(m.resolved_at);
        if (resolved >= this.since) this.archived.add(resolved, by);
        if (!m.taken_back_at && (!resolved || resolved >= this.since)) {
          if (by > 0) this.rootDays.set(m.id, { thread: m.thread_id, day: this.dayOf(created), resolved });
          else this.rootDays.delete(m.id);
        }
      }
      if (!m.taken_back_at && m.author.kind === "agent") this.oldAgents.add(m.thread_id, by);
      return;
    }
    const resolved = root ? this.dayOf(m.resolved_at) : "";
    if (root && resolved) this.archived.add(resolved, by);
    if (m.taken_back_at) return;
    const day = this.dayOf(m.created_at);
    if (!day) return;
    if (root) {
      this.roots.add(day, by);
      if (by > 0) this.rootDays.set(m.id, { thread: m.thread_id, day, resolved });
      else this.rootDays.delete(m.id);
    }
    if (day < this.since) {
      if (m.author.kind === "agent") this.oldAgents.add(m.thread_id, by);
      return;
    }
    addIn(this.threads, day, m.thread_id, by);
    if (m.author.kind === "agent") {
      this.agentMessages.add(day, by);
      const host = hostOf(m);
      addIn(this.hosts, day, typeof host === "string" ? host : USAGE_NO_HOST, by);
      addIn(this.sessions, day, `${host}\u0000${sessionOf(m)}`, by);
      const at = msOf(m.created_at);
      if (at !== null) {
        const first = this.firstAgent.get(m.thread_id);
        if (by < 0) {
          if (first === at) this.firstAgent.set(m.thread_id, null);
        } else if (!utcWritten(m.created_at)) this.firstAgent.set(m.thread_id, null);
        else if (first === undefined || (first !== null && at < first)) this.firstAgent.set(m.thread_id, at);
      }
    } else if (!root && usagePersonAnswer(m)) {
      const at = msOf(m.created_at);
      if (at !== null) {
        let threads = this.replies.get(day);
        if (!threads) this.replies.set(day, (threads = new Map()));
        const ats = threads.get(m.thread_id) ?? [];
        if (by > 0) ats.push(at);
        else ats.splice(ats.indexOf(at), 1);
        if (ats.length > 0) threads.set(m.thread_id, ats);
        else threads.delete(m.thread_id);
        if (threads.size === 0) this.replies.delete(day);
      }
    }
    for (const file of m.attachments ?? []) addIn(this.attachments, day, typeof file.kind === "string" ? file.kind : "", by);
    if (nudged(m)) this.nudges.add(day, by);
    if (m.scheduled_run) {
      this.runs.add(day, by);
      if (runFailed(m)) this.failed.add(day, by);
    }
  }

  archivedOn(day: string) {
    return this.archived.get(day);
  }
  rootsOn(day: string) {
    return this.roots.get(day);
  }
  activeOn(day: string) {
    return this.threads.get(day)?.counts.size ?? 0;
  }
  hostsOn(day: string): Iterable<string> {
    return this.hosts.get(day)?.counts.keys() ?? [];
  }
  sessionsOn(day: string) {
    return this.sessions.get(day)?.counts.size ?? 0;
  }
  attachmentsOn(day: string): Iterable<[string, number]> {
    return this.attachments.get(day)?.counts ?? [];
  }
  nudgesOn(day: string) {
    return this.nudges.get(day);
  }
  runsOn(day: string) {
    return this.runs.get(day);
  }
  failedOn(day: string) {
    return this.failed.get(day);
  }
  agentMessagesOn(day: string) {
    return this.agentMessages.get(day);
  }
  repliesOn(day: string): Iterable<[string, readonly number[]]> {
    return this.replies.get(day) ?? [];
  }
  rootList(): Iterable<{ thread: string; day: string; resolved: string }> {
    return this.rootDays.values();
  }
  launch(id: string) {
    return this.launchOf.get(id);
  }
  hasReaskNotes(threadId: string) {
    return this.reaskNotes.get(threadId) > 0;
  }

  /** Each thread's newest day on or before `day`, from `since` on (a thread missing had none since). */
  newestUpTo(day: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const [d, threads] of this.threads) {
      if (d > day) continue;
      for (const thread of threads.counts.keys()) {
        const seen = out.get(thread);
        if (seen === undefined || d > seen) out.set(thread, d);
      }
    }
    return out;
  }

  /** `UsageDayInput.firstAgentAt` from what is kept; null when only the thread can tell. */
  firstAgentUpTo(threadId: string, day: string): number | undefined | null {
    // One before `since` is earlier than every time a report reads, which is all the answer is compared with.
    if (this.oldAgents.get(threadId) > 0) return usageFirstBefore(this.sinceMs);
    const at = this.firstAgent.get(threadId);
    if (at === undefined || at === null) return at;
    // Kept only while its day is its time's UTC day: the earliest time is then the earliest day too.
    return isoDay(at) <= day ? at : undefined;
  }

  /** Everything kept, sorted (the kept check). */
  snapshot(): unknown {
    const byKey = <T>([a]: [string, T], [b]: [string, T]) => (a < b ? -1 : a > b ? 1 : 0);
    const tally = (t: Tally) => Object.fromEntries([...t.counts].sort(byKey));
    const perDay = (m: Map<string, Tally>) => Object.fromEntries([...m].sort(byKey).map(([d, t]) => [d, tally(t)]));
    return {
      archived: tally(this.archived),
      roots: tally(this.roots),
      threads: perDay(this.threads),
      hosts: perDay(this.hosts),
      sessions: perDay(this.sessions),
      attachments: perDay(this.attachments),
      nudges: tally(this.nudges),
      runs: tally(this.runs),
      failed: tally(this.failed),
      agentMessages: tally(this.agentMessages),
      replies: Object.fromEntries([...this.replies].sort(byKey).map(([d, threads]) => [d, Object.fromEntries([...threads].sort(byKey).map(([t, ats]) => [t, [...ats].sort((a, b) => a - b)]))])),
      rootDays: Object.fromEntries([...this.rootDays].sort(byKey)),
      launches: Object.fromEntries([...this.launchOf].sort(byKey)),
      reaskNotes: tally(this.reaskNotes),
      oldAgents: tally(this.oldAgents),
    };
  }
}

/** What `firstAgentAt` answers for a thread whose earliest agent message is before the counts' first day. */
export const usageFirstBefore = (sinceMs: number) => sinceMs - 1;

/** The thread's earliest agent message on or before `day`, from its messages: what `firstAgentAt` answers. */
export function usageFirstAgentOf(messages: Iterable<InboxMessage>, day: string): number | undefined {
  let first: number | undefined;
  for (const m of messages) {
    if (m.taken_back_at || m.author.kind !== "agent") continue;
    const d = usageDayOf(m.created_at);
    if (!d || d > day) continue;
    const at = msOf(m.created_at);
    if (at !== null && (first === undefined || at < first)) first = at;
  }
  return first;
}

/** The day input from a walk of every message (tests, and a store's Decision data input). */
export function usageDayInputOf(input: DecisionDataInput, launchedRoots: readonly InboxMessage[]): UsageDayInput {
  const days = new InboxUsageDays();
  const byThread = new Map<string, InboxMessage[]>();
  for (const m of input.messages) {
    days.message(undefined, m);
    const list = byThread.get(m.thread_id);
    if (list) list.push(m);
    else byThread.set(m.thread_id, [m]);
  }
  return {
    days,
    firstAgentAt: (threadId, day) => {
      const kept = days.firstAgentUpTo(threadId, day);
      return kept !== null ? kept : usageFirstAgentOf(byThread.get(threadId) ?? [], day);
    },
    launches: () => launchedRoots.map((root) => root.launch),
    questions: input.questions.map((q) => usageQuestionOf(q, input.byId)),
    reaskListedIds: input.reaskListedIds,
  };
}
