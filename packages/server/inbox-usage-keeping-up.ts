/**
 * How the person keeps up with the Inbox, for one past UTC day: the usage
 * report's version-4 facts (USAGE_KEEPING_UP_FACTS in
 * @plannotator/core/usage-metrics), worked out from what the store already
 * holds in memory. Also what `scripts/inbox-usage-week.ts` prints, raw, for
 * the person's own store.
 *
 * Only counts come out. A message's words, a title, a project, a path, a
 * session or a model are never read here; a question's Other, note or written
 * answer is read only to tell whether it holds any words. The day is the UTC
 * day the report is about, and an hour is a UTC hour of it: hours are only
 * counted (how many different ones), never kept or sent.
 *
 * The rules, for `day`:
 *  - open: threads whose first message was written by the end of the day and
 *    that were not archived by then (still not archived, or archived on a
 *    later day). A taken-back first message is no thread.
 *  - idle_7d: of those, threads whose newest message up to the end of the day
 *    is from 7 or more UTC days before it (written on the 1st, idle from the
 *    8th).
 *  - waiting: of the open threads, those with a question or action item an
 *    agent asked by the end of the day that still waited on the person then:
 *    not yet sent as answered or skipped, marked done, can't or skip, answered
 *    in a reply, set aside by Mark read, or replaced (each by its own moment).
 *    A pick not yet sent still waits. As in the Inbox's own waiting count, one
 *    a still-waiting Re-ask lists does not wait (the agent will ask it again).
 *  - answer time: questions answered that day (sent, not skipped), by the time
 *    from the agent's message to the answer (the pick, or the Send that
 *    carried it): under 5 minutes, 5 minutes to under an hour, an hour to
 *    under a day, longer. A question asked before midnight and answered after
 *    counts on the day it was answered.
 *  - how: the same questions, as answered in the person's own words (an Other,
 *    a note or a written answer: any of them wins), with exactly the
 *    recommendation, or with another choice. Skipped questions are the
 *    report's `inbox.questions.skipped`, counted the same way.
 *  - withdrawn: questions an agent replaced with a newer one or withdrew (both
 *    are `superseded_by`), on the day of the agent's message that did it.
 *  - ask nothing: agents' messages written that day that hold no question and
 *    no action item, of all agents' messages written that day.
 *  - answer hours: the different UTC hours of the day in which the person
 *    answered: picked or skipped a sent answer to a question, marked an action
 *    item (Done, Can't do it, Skip), or wrote a reply in a thread an agent had
 *    already written in. A message that starts a thread, or a reply in a
 *    thread no agent has written in yet, is not an answer. Nor are the Inbox's
 *    own notes (a 👍 or tray reaction's note, Mark read, Tidy and the like), a
 *    skill emoji's reply (a reaction, not words) or a Re-ask press.
 * Taken-back messages count nowhere. Action items are not questions.
 */
import { isInboxCoordinatorReply, isInboxNote, type InboxMessage, type InboxQuestionRecord, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { USAGE_SHARE_MIN } from "@plannotator/core/usage-metrics";
import type { UsageRawFacts } from "@plannotator/shared/usage-report";
import { decisionRowOf, reaskedLookup, type DecisionDataInput } from "@plannotator/shared/inbox/decision-data";

export interface InboxKeepingUp {
  open: number;
  idle7d: number;
  waiting: number;
  answerTime: { under5m: number; under1h: number; under1d: number; longer: number };
  how: { recommended: number; otherChoice: number; ownWords: number; skipped: number };
  withdrawn: number;
  agentMessages: number;
  askNothing: number;
  answerHours: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A thread is idle once its newest message is this many UTC days before the report's day. */
export const KEEPING_UP_IDLE_DAYS = 7;

const dayOf = (iso: unknown): string => (typeof iso === "string" ? iso.slice(0, 10) : "");
const msOf = (iso: unknown): number | null => {
  if (typeof iso !== "string") return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};
const hasWords = (text: unknown): boolean => typeof text === "string" && text.trim() !== "";

/** Whether a person's message is an answer they wrote (not a note the Inbox wrote, a reaction or a Re-ask press). */
function personAnswer(m: InboxMessage): boolean {
  if (!isPersonAuthor(m.author) || isInboxNote(m) || isInboxCoordinatorReply(m)) return false;
  if ((m.reask?.length ?? 0) > 0) return false;
  return !m.skill_reaction;
}

/**
 * When a question or action item stopped waiting on the person (ms), Infinity while it still waits, or null when it
 * never waited on them (not an agent's, taken back, unreadable).
 */
function settledAt(q: InboxQuestionRecord, byId: Pick<ReadonlyMap<string, InboxMessage>, "get">): number | null {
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

/** The day's counts. `tick` is called once per message and question (the caller's time budget). */
export function inboxKeepingUp(day: string, input: DecisionDataInput, tick: () => void = () => {}): InboxKeepingUp {
  const start = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(start)) throw new Error("keeping up: bad day");
  const end = start + DAY;
  const out: InboxKeepingUp = {
    open: 0,
    idle7d: 0,
    waiting: 0,
    answerTime: { under5m: 0, under1h: 0, under1d: 0, longer: 0 },
    how: { recommended: 0, otherChoice: 0, ownWords: 0, skipped: 0 },
    withdrawn: 0,
    agentMessages: 0,
    askNothing: 0,
    answerHours: 0,
  };

  // Messages that hold a question or an action item (by id only).
  const asking = new Set<string>();
  for (const q of input.questions) asking.add(q.message_id);

  const hours = new Set<number>();
  const addHour = (at: number | null) => {
    if (at !== null && at >= start && at < end) hours.add(new Date(at).getUTCHours());
  };
  const newest = new Map<string, string>(); // thread → newest message's UTC day, up to `day`
  const firstAgent = new Map<string, number>(); // thread → its earliest agent message (ms), up to `day`
  const replies: { thread: string; at: number }[] = []; // the person's replies written that day
  const roots: InboxMessage[] = [];
  for (const m of input.messages) {
    tick();
    if (m.taken_back_at) continue;
    const d = dayOf(m.created_at);
    if (!d || d > day) continue;
    const seen = newest.get(m.thread_id);
    if (seen === undefined || d > seen) newest.set(m.thread_id, d);
    if (m.reply_to === null) roots.push(m);
    if (m.author.kind === "agent") {
      const at = msOf(m.created_at);
      const first = firstAgent.get(m.thread_id);
      if (at !== null && (first === undefined || at < first)) firstAgent.set(m.thread_id, at);
    }
    if (d !== day) continue;
    if (m.author.kind === "agent") {
      out.agentMessages++;
      if (!asking.has(m.id)) out.askNothing++;
    } else if (m.reply_to !== null && personAnswer(m)) {
      const at = msOf(m.created_at);
      if (at !== null) replies.push({ thread: m.thread_id, at });
    }
  }
  // A reply answers only in a thread an agent had already written in; starting a thread is not answering.
  for (const r of replies) {
    const first = firstAgent.get(r.thread);
    if (first !== undefined && first < r.at) addHour(r.at);
  }
  const isReasked = reaskedLookup(input);
  const openThreads = new Set<string>();
  for (const root of roots) {
    const archived = dayOf(root.resolved_at);
    if (archived && archived <= day) continue;
    out.open++;
    openThreads.add(root.thread_id);
    const last = newest.get(root.thread_id);
    if (last && (start - Date.parse(`${last}T00:00:00Z`)) / DAY >= KEEPING_UP_IDLE_DAYS) out.idle7d++;
  }

  const waiting = new Set<string>();
  for (const q of input.questions) {
    tick();
    const asked = input.byId.get(q.message_id);
    if (asked && openThreads.has(asked.thread_id) && !waiting.has(asked.thread_id) && msOf(asked.created_at)! < end) {
      const settled = settledAt(q, input.byId);
      // As the Inbox's own waiting count: one a still-waiting Re-ask lists is the agent's to ask again.
      if (settled !== null && settled >= end && !isReasked(asked.thread_id, q.id)) waiting.add(asked.thread_id);
    }
    // The person's own mark on an action item (Done, Can't do it, Skip) answers it.
    const mark = q.action_result;
    if (mark) addHour(mark.by === "person" ? (mark.staged ? null : msOf(mark.at)) : msOf(mark.person?.at));
    const row = decisionRowOf(q, input.byId, input.headOf, input.closedByArchive);
    if (!row) continue;
    if (row.fate === "replaced") {
      const by = q.superseded_by ? msOf(input.byId.get(q.superseded_by.message_id)?.created_at) : null;
      if (by !== null && by >= start && by < end) out.withdrawn++;
      continue;
    }
    if ((row.fate !== "answered" && row.fate !== "skipped") || row.answered_at === null) continue;
    if (!(row.answered_at >= start && row.answered_at < end)) continue;
    addHour(row.answered_at);
    if (row.fate === "skipped") {
      out.how.skipped++;
      continue;
    }
    const waited = row.answered_at - row.asked_at;
    if (waited < 5 * MINUTE) out.answerTime.under5m++;
    else if (waited < HOUR) out.answerTime.under1h++;
    else if (waited < DAY) out.answerTime.under1d++;
    else out.answerTime.longer++;
    const answer = q.answer;
    if (hasWords(answer?.other) || hasWords(answer?.note) || hasWords(answer?.text)) out.how.ownWords++;
    else if (row.took === true) out.how.recommended++;
    else out.how.otherChoice++;
  }
  out.answerHours = hours.size;
  out.waiting = waiting.size;
  return out;
}

/** The counts as the report's raw facts (the sender buckets them; the share is a percentage, -1 under 10 messages). */
export function keepingUpFacts(k: InboxKeepingUp): UsageRawFacts {
  return {
    "inbox.threads.open": k.open,
    "inbox.threads.idle_7d": k.idle7d,
    "inbox.threads.waiting": k.waiting,
    "inbox.answer_time.under_5m": k.answerTime.under5m,
    "inbox.answer_time.under_1h": k.answerTime.under1h,
    "inbox.answer_time.under_1d": k.answerTime.under1d,
    "inbox.answer_time.longer": k.answerTime.longer,
    "inbox.answered_how.recommended": k.how.recommended,
    "inbox.answered_how.other_choice": k.how.otherChoice,
    "inbox.answered_how.own_words": k.how.ownWords,
    "inbox.questions.withdrawn": k.withdrawn,
    "inbox.messages.ask_nothing": k.agentMessages >= USAGE_SHARE_MIN ? (k.askNothing * 100) / k.agentMessages : -1,
    "inbox.answer_hours": k.answerHours,
  };
}
