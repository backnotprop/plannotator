/**
 * The usage facts as main computed them before the per-day counts (packages/shared/inbox/usage-days.ts): a walk of
 * every message (`decisionDataInput`) and the launched roots. The reference the indexed facts are held to.
 */
import type { PlannotatorConfig } from "../../packages/shared/config";
import { usageAgentKind, usageInboxCaps } from "../../packages/server/inbox-usage-facts";
import { inboxLaunchInOrca, inboxLaunchInRex, inboxLaunchInT3, isInboxCoordinatorReply, isInboxNote, type InboxMessage, type InboxQuestionRecord, isAgentAuthor, isPersonAuthor } from "../../packages/core/inbox-types";
import { USAGE_SHARE_MIN, type UsageArtifactKind } from "../../packages/core/usage-metrics";
import type { UsageRawFacts } from "../../packages/shared/usage-report";
import { decisionRowOf, reaskedLookup, type DecisionDataInput } from "../../packages/shared/inbox/decision-data";
export interface WalkUsageDeps {
  store: {
    decisionDataInput(): DecisionDataInput;
    launchedRoots(): InboxMessage[];
    initiatives(): readonly { deleted_at?: string | null }[];
    threadTagMarkList(): readonly { thread_id: string; at: string }[];
    scheduledThreads(): readonly { enabled?: boolean; triggers?: readonly unknown[] }[];
    artifactPins(): readonly unknown[];
    threadIds(): string[];
    replyDraft(threadId: string): unknown;
  };
  config: () => PlannotatorConfig;
  links: () => readonly unknown[];
  devices: () => readonly { platform: string; revoked_at: string | null; last_seen_at: string }[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  clock?: () => number;
  budgetMs?: number;
}


interface InboxKeepingUp {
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
const KEEPING_UP_IDLE_DAYS = 7;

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
function walkKeepingUp(day: string, input: DecisionDataInput, tick: () => void = () => {}): InboxKeepingUp {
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
function keepingUpFacts(k: InboxKeepingUp): UsageRawFacts {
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

const DIAGRAMS = new Set(["mermaid", "graphviz", "plannotator-diagram"]);

function artifactKind(kind: string): UsageArtifactKind {
  if (kind === "markdown" || kind === "text") return "doc";
  if (kind === "html") return "page";
  if (DIAGRAMS.has(kind)) return "diagram";
  if (kind === "image") return "image";
  if (kind === "video" || kind === "audio") return "media";
  return "other";
}



/** The UTC day of a time in ms, or null when it is not a time a Date can hold. */
function dayOfMs(at: unknown): string | null {
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}


/** The Inbox's raw facts for `day` (YYYY-MM-DD), as main worked them out. */
export function walkUsageFacts(day: string, deps: WalkUsageDeps): UsageRawFacts {
  const clock = deps.clock ?? (() => performance.now());
  const budget = deps.budgetMs ?? Number.POSITIVE_INFINITY;
  const start = clock();
  let ticks = 0;
  const tick = () => {
    if ((++ticks & 1023) === 0 && clock() - start > budget) throw new Error(`over ${budget} ms`);
  };
  const env = deps.env ?? process.env;
  const out: UsageRawFacts = {};
  const inc = (path: string, n = 1) => {
    out[path] = (out[path] ?? 0) + n;
  };

  const caps = usageInboxCaps(deps.config(), env, deps.platform ?? process.platform);
  for (const [cap, on] of Object.entries(caps)) out[`inbox.caps.${cap}`] = on ? 1 : 0;

  const input = deps.store.decisionDataInput();
  const sessions = new Set<string>();
  const active = new Set<string>();
  for (const m of input.messages) {
    tick();
    if (m.reply_to === null && dayOf(m.resolved_at) === day) inc("inbox.threads.archived");
    if (dayOf(m.created_at) !== day || m.taken_back_at) continue;
    active.add(m.thread_id);
    if (m.reply_to === null) inc("inbox.threads.new");
    if (m.author.kind === "agent") {
      out[`inbox.agents.${usageAgentKind(m.author.host)}`] = 1;
      sessions.add(`${m.author.host}\u0000${m.author.session}`);
    }
    for (const a of m.attachments ?? []) inc(`inbox.artifacts.made_${artifactKind(a.kind)}`);
    if (m.nudge && !m.nudge.from) inc("inbox.grid.nudges");
    if (m.scheduled_run) {
      inc("inbox.routines.runs");
      if (m.scheduled_run.failed || m.scheduled_run.skipped) inc("inbox.routines.failed");
    }
  }
  out["inbox.sessions"] = sessions.size;
  out["inbox.threads.active"] = active.size;

  for (const q of input.questions) {
    tick();
    const row = decisionRowOf(q, input.byId, input.headOf, input.closedByArchive);
    if (!row) continue;
    // A time that is not a date skips this question only, never the day's whole report.
    const asked = dayOfMs(row.asked_at);
    if (asked === null) continue;
    if (asked === day) inc("inbox.questions.asked");
    if (row.answered_at !== null && dayOfMs(row.answered_at) === day) {
      if (row.fate === "answered") inc("inbox.questions.answered");
      else if (row.fate === "skipped") inc("inbox.questions.skipped");
    }
  }

  for (const root of deps.store.launchedRoots()) {
    tick();
    const launch = root.launch;
    if (!launch || dayOf(launch.started_at) !== day) continue;
    inc("inbox.started.total");
    if (launch.error) inc("inbox.started.failed");
    const place = inboxLaunchInOrca(launch) ? "orca" : inboxLaunchInT3(launch) ? "t3" : inboxLaunchInRex(launch) ? "rex" : "inbox";
    inc(`inbox.started.in_${place}`);
  }

  out["inbox.tags.defined"] = deps.store.initiatives().filter((t) => !t.deleted_at).length;
  const marked = new Set<string>();
  for (const mark of deps.store.threadTagMarkList()) {
    tick();
    if (dayOf(mark.at) === day) marked.add(mark.thread_id);
  }
  out["inbox.tags.marked"] = marked.size;

  let drafts = 0;
  for (const id of deps.store.threadIds()) {
    tick();
    if (deps.store.replyDraft(id)) drafts++;
  }
  out["inbox.drafts.open"] = drafts;

  // Routines only: a super thread is a record with triggers in the same file (inbox-scheduled.ts `isEventSuper`).
  out["inbox.routines.on"] = deps.store.scheduledThreads().filter((s) => s.enabled !== false && !s.triggers?.length).length;
  out["inbox.artifacts.pinned"] = deps.store.artifactPins().length;

  out["inbox.devices.computers"] = deps.links().length;
  const phones = deps.devices().filter((d) => d.platform === "ios" && !d.revoked_at);
  out["inbox.devices.phones"] = phones.length;
  out["inbox.devices.phone_used"] = phones.some((d) => dayOf(d.last_seen_at) === day) ? 1 : 0;

  // Version 4 (inbox-usage-keeping-up.ts): all or nothing. A failure leaves them out, and the report goes as
  // version 3, exactly as before; only the time budget still abandons the whole day.
  try {
    Object.assign(out, keepingUpFacts(walkKeepingUp(day, input, tick)));
  } catch {
    // Left out, as main left them out.
  }

  if (clock() - start > budget) throw new Error(`over ${budget} ms`);
  return out;
}
