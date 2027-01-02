/**
 * What the `coordinator` switch's commands show (docs/agent-guides/inbox-coordinator.md): one held thread as the
 * coordinator reads it (`list`, `show`, `agent`) and as the person knows it (`person`, with its `would_wonder` lines).
 * Pure: built from what the Inbox already keeps (the thread's messages with their seq, its list row, its agent, its
 * PRs, its checklist, the record's entry), so the route and the tests share it.
 *
 * Facts the Inbox does not keep are never guessed: no release is known for a PR, so a merged PR reads merged and
 * `release` is null; the Inbox keeps how far a look reached (a seq), not when it happened, so "seen" is the time of
 * the newest message the person had seen.
 */
import { statusLineOf } from "./coordinator";
import type { InboxAgent, InboxCloudFacts, InboxRun, InboxRunsIn, InboxListRow, InboxMessageWire, InboxQuestion, InboxSteps, InboxThread, InboxThreadPullsSummaryItem } from "@plannotator/core/inbox-types";
import { inboxRowArchived, inboxRunsInWords, isInboxCoordinatorPick, isInboxCoordinatorReply, isInboxNote, isPersonAuthor } from "@plannotator/core/inbox-types";
import { lookBoundary } from "@plannotator/core/inbox-folding";
import type { InboxCoordinatorActivity, InboxCoordinatorThread } from "./coordinator-types";
import { COORDINATOR_CAPS } from "./coordinator-fields";
import { waitsForLimit } from "./coordinator-limits";
import { coordinatorPlaceOf, type CoordinatorGroup } from "./coordinator-groups";
import { coordinatorStuckReading, type CoordinatorStuckReading } from "./coordinator-stuck";
import { correctionOf, type CoordinatorCorrection } from "./coordinator-correct";
import type { GridThreadIn } from "./grid";

/** A held thread's state as the commands name it (`list --state`). No `shipped`: it needs a release fact, and none is kept yet. */
export const COORDINATOR_STATES = ["needs_person", "stuck", "working", "in_review", "merged"] as const;
export type CoordinatorStateName = (typeof COORDINATOR_STATES)[number] | "done" | "quiet" | "unknown";
/** What `list --state` takes: a state, the threads marked done, or those the coordinator put in Quiet. */
export const COORDINATOR_LIST_STATES = [...COORDINATOR_STATES, "done", "quiet"] as const;

const STATE_OF: Record<CoordinatorGroup, CoordinatorStateName> = { needs_you: "needs_person", stuck: "stuck", working: "working", in_review: "in_review", merged: "merged", done: "done" };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** An open question this old, with work done since, may no longer matter. */
export const WONDER_QUESTION_AGE_MS = DAY;
/** An answer with nothing after it for this long. */
export const WONDER_ANSWER_QUIET_MS = 2 * HOUR;

/** One held thread and what the Inbox keeps of it. */
export interface CoordinatorThreadIn {
  entry: InboxCoordinatorThread;
  /** Its messages with their seq (the store's `windowThread`); null when it is not on this computer any more. */
  thread: InboxThread | null;
  /** Its list row with Grid's fields (steps, PR summary); null when the list has none. */
  row: InboxListRow | null;
  /** The session that owns it now (`store.threadOwner`), and that session's agent as the Agents list has it. */
  owner: { host: string | null; session: string } | null;
  agent: InboxAgent | null;
  /** Whether this is the thread its agent last moved in (its terminal prompt, its turn, are here). */
  agentHere: boolean;
  /** Its latest checklist, or null. */
  steps: InboxSteps | null;
  /** Its agent was stopped (the launch engine's run line on this computer) and has not started again. */
  stopped?: boolean;
  /** Its agent failed (the run line: its start, its clone, its last turn, or its CLI is gone). */
  failed?: boolean;
  /** Its newest launch's run line (null or absent: none, or live and idle): what tells an agent that hangs. */
  run?: InboxRun | null;
  /** Its agent runs an older Plannotator that a reload replaces. */
  old_plugin?: boolean;
  /** The Inbox started moments ago: a session that only rests may still read as stopped or ended until it is heard again. */
  reconnecting?: boolean;
}

/** "45 min", "3 h", "2 d". */
export function ageWords(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < HOUR) return `${Math.max(1, Math.round(safe / MIN))} min`;
  if (safe < DAY) return `${Math.round(safe / HOUR)} h`;
  return `${Math.round(safe / DAY)} d`;
}

const since = (iso: string | null | undefined, now: number): string | null => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? ageWords(now - at) : null;
};
const firstLine = (text: string, max = 200): string => {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  const clean = line.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
const after = (iso: string | null | undefined, from: number) => !!iso && Date.parse(iso) > from;

export function threadName(t: Pick<CoordinatorThreadIn, "row" | "thread" | "entry">): string {
  return t.row?.thread_name || t.row?.subject || t.thread?.thread_name || t.thread?.subject || t.entry.thread_id;
}

const words = (m: InboxMessageWire) => !isInboxNote(m);
const agentMessages = (t: CoordinatorThreadIn) => (t.thread?.messages ?? []).filter((m) => m.author.kind === "agent" && words(m));
/** A message whose alert still waits (do-it.ts) asks nobody yet. */
export const questionsOf = (t: CoordinatorThreadIn): InboxQuestion[] => (t.thread?.messages ?? []).flatMap((m) => (m.alert_held_until ? [] : (m.questions ?? [])));
export const questionId = (q: Pick<InboxQuestion, "message_id" | "key">) => `${q.message_id}/${q.key}`;
export const waiting = (q: InboxQuestion) => q.state === "open" || q.state === "picked";

/** The thread as Grid reads it, from the server's row (the window's `gridThreads`, for this computer's own thread). */
function gridInOf(t: CoordinatorThreadIn, row: InboxListRow): GridThreadIn {
  const mark = t.agent?.status_mark;
  const items = row.pulls?.items ?? (row.pulls ? [{ key: row.pulls.headline.key, state: row.pulls.headline.state, added_at: null, read_at: null, checks: null, review: null }] : []);
  return {
    id: row.thread_id,
    name: threadName(t),
    machine: null,
    agent: t.agent ? { key: t.agent.id, name: t.agent.label ?? t.agent.host ?? "agent", host: t.agent.host } : t.owner ? { key: t.owner.session, name: t.owner.host ?? "agent", host: t.owner.host } : null,
    agentState: t.agent?.state ?? null,
    agentHere: t.agentHere,
    agentEndedAt: t.agent && !t.agent.live ? t.agent.last_seen_at : null,
    terminal: mark?.state === "blocked" && mark.where === "terminal" && mark.kind ? mark.kind : null,
    running: row.run === "working" || row.run === "starting",
    created_at: row.created_at,
    last_agent_at: row.last_agent_at ?? null,
    section: row.section,
    waiting_since: row.waiting_since,
    prompt: row.questions.prompt,
    open: row.questions.open,
    actions: row.questions.actions ?? 0,
    plan: row.plan_waiting === true,
    sent: row.sent ? { at: row.sent.at, checked_at: row.sent.checked_at } : null,
    session_ended: row.session_ended === true,
    pulls: items.map((item) => ({ key: item.key, label: labelOf(item.key), state: item.state, added_at: item.added_at, read_at: item.read_at, checks: item.checks, ...("checks_at" in item && item.checks_at ? { checks_at: item.checks_at } : {}), review: item.review })),
    rowPull: row.pulls?.headline.state ?? null,
    steps: row.steps_progress ? { ...row.steps_progress } : null,
    seen: null,
    nudge: null,
    hidden: false,
  };
}

/** Why the thread is stuck, or null when it is not (coordinator-stuck.ts): what `stateOf` places it by, and the windows (`stuck_threads`). Never one marked done or archived: nobody waits on it. */
export function stuckOf(t: CoordinatorThreadIn, now: number): { why: string | null } | null {
  const read = stuckReadingOf(t, now);
  return read && { why: read.why };
}

/** The same, with the key a correction is held to and whether it is a real problem (coordinator-stuck.ts). */
export function stuckReadingOf(t: CoordinatorThreadIn, now: number): CoordinatorStuckReading | null {
  if (!t.row || t.entry.done_at || (t.row.resolved_at && inboxRowArchived(t.row))) return null;
  return coordinatorStuckReading(t, gridInOf(t, t.row), now);
}

/** The thread's state as every command, count and notice has it: one the coordinator put in Quiet is quiet, and in no other count, unless it needs the person. */
export function stateOf(t: CoordinatorThreadIn, now: number): CoordinatorStateName {
  const state = workStateOf(t, now);
  return t.entry.quiet_at && !t.entry.done_at && !t.entry.released_at && state !== "needs_person" && state !== "unknown" ? "quiet" : state;
}

/**
 * The stuck ones of a coordinator's threads, each with why, for its windows (`stuck_threads`): exactly those every command
 * and count calls stuck, so the window's number is the command's.
 */
export const stuckThreadsOf = (threads: readonly CoordinatorThreadIn[], now: number): Record<string, string | null> =>
  Object.fromEntries(threads.filter((t) => stateOf(t, now) === "stuck").map((t) => [t.entry.thread_id, stuckOf(t, now)?.why ?? null]));

/** The state of its work, in Quiet or not. */
export function workStateOf(t: CoordinatorThreadIn, now: number): CoordinatorStateName {
  if (!t.row) return t.entry.done_at ? "done" : "unknown";
  if (t.row.answered_not_sent) return "needs_person";
  const place = coordinatorPlaceOf(gridInOf(t, t.row), now, {
    done: !!t.entry.done_at, stopped: t.stopped, stuck: stuckOf(t, now), corrected: correctedOf(t, now)?.as ?? null,
  });
  return STATE_OF[place.group];
}

/** The coordinator's correction of the thread that holds now (coordinator-correct.ts), or null. */
export const correctedOf = (t: CoordinatorThreadIn, now: number): CoordinatorCorrection | null =>
  t.row && t.entry.corrected ? correctionOf(t.entry, gridInOf(t, t.row), !!t.failed, stuckReadingOf(t, now)?.key ?? null) : null;

/** What its agent is doing: working, idle, blocked (and on what), stopped, failed, or ended. */
export function doingOf(t: CoordinatorThreadIn): { doing: "working" | "idle" | "blocked" | "stopped" | "failed" | "ended" | null; blocked_on: string | null } {
  if (t.stopped) return { doing: "stopped", blocked_on: null };
  if (t.row?.plan_limit?.state === "waiting") return { doing: "blocked", blocked_on: waitsForLimit(t.row.plan_limit, Date.now()) };
  if (t.failed) return { doing: "failed", blocked_on: null };
  const agent = t.agent;
  const mark = agent?.status_mark;
  if (mark?.state === "blocked" && mark.where === "terminal") return { doing: "blocked", blocked_on: mark.kind === "question" ? "question in its terminal" : "permission prompt in its terminal" };
  if (agent && (!agent.live || agent.state === "ended")) return { doing: "ended", blocked_on: null };
  if (questionsOf(t).some(waiting) || agent?.state === "waiting") return { doing: "blocked", blocked_on: "the person's answer" };
  if (agent?.state === "working" || t.row?.run === "working") return { doing: "working", blocked_on: null };
  if (agent?.state === "idle") return { doing: "idle", blocked_on: null };
  return { doing: null, blocked_on: null };
}

/** A PR of the thread as its list row's summary has it, with its label (`#318`). */
type PullIn = InboxThreadPullsSummaryItem & { label: string };
const labelOf = (key: string) => {
  const match = /#(\d+)(:pull)?$/.exec(key);
  return match ? `${match[2] ? "!" : "#"}${match[1]}` : key;
};
export const activePulls = (t: Pick<CoordinatorThreadIn, "row">): PullIn[] => {
  const summary = t.row?.pulls;
  if (!summary) return [];
  const items = summary.items ?? [{ key: summary.headline.key, state: summary.headline.state, added_at: "", read_at: null, checks: null, review: null }];
  return items.map((item) => ({ ...item, label: labelOf(item.key) })).sort((a, b) => Number(b.key === summary.headline.key) - Number(a.key === summary.headline.key));
};
/** When the Inbox saw it merged (its read). */
const mergedAt = (p: PullIn) => (p.state === "merged" ? p.read_at : null);

function lastActivity(t: CoordinatorThreadIn): { at: string; by: "agent" | "person" | "coordinator"; words: string } | null {
  const last = [...(t.thread?.messages ?? [])].reverse().find(words);
  if (!last) return null;
  // The coordinator's answer or plan reply is stored as the person's, but they did not write it.
  const by = isInboxCoordinatorReply(last) ? "coordinator" : isPersonAuthor(last.author) ? "person" : "agent";
  // A message that opens with a question card: the question, not the card's fence.
  const line = firstLine(last.body ?? "");
  return { at: last.created_at, by, words: line.startsWith(":::") && last.questions?.[0] ? firstLine(last.questions[0].prompt) : line };
}

const messageOf = (t: Pick<CoordinatorThreadIn, "thread">, id: string) => t.thread?.messages.find((m) => m.id === id) ?? null;

/** What changed since a question was asked: steps done, PR changes, messages from its agent. */
function sinceAsked(t: CoordinatorThreadIn, askedAt: number) {
  const steps = (t.steps?.steps ?? []).filter((s) => s.status === "done" && after(s.at, askedAt)).length;
  const prs = activePulls(t).flatMap((p) => (after(mergedAt(p), askedAt) ? [`${p.label} merged`] : after(p.added_at, askedAt) ? [`${p.label} opened`] : after(p.checks ? p.checks_at : null, askedAt) ? [`${p.label} checks ${p.checks}`] : []));
  const messages = agentMessages(t).filter((m) => after(m.created_at, askedAt)).length;
  return { steps_done: steps, prs, messages };
}

export function answeredAt(t: Pick<CoordinatorThreadIn, "thread">, q: InboxQuestion): string | null {
  if (q.answered_in_reply) return q.answered_in_reply.at;
  if (q.sent_reply_id) return messageOf(t, q.sent_reply_id)?.created_at ?? q.picked_at;
  return q.picked_at;
}
const answerWords = (q: InboxQuestion): string | null => {
  if (q.answered_in_reply) return firstLine(q.answered_in_reply.quote, 120);
  const a = q.answer;
  if (!a) return null;
  return [...(a.selected ?? []), a.other, a.text].filter((w): w is string => !!w && !!w.trim()).join(", ") || null;
};

/** What a thread's agent runs in (`InboxRunsIn`; null: not known, or not running) and the linked computer it runs on (null: this one). */
export interface CoordinatorAgentPlace {
  runs_in: InboxRunsIn | null;
  machine: string | null;
  /** In the cloud: what is known of it without asking. */
  cloud?: InboxCloudFacts | null;
}
/** What went wrong last in an agent's cloud or turn, in the note its thread has of it. */
function lastTrouble(t: CoordinatorThreadIn): { at: string; words: string } | null {
  const last = t.thread?.messages.findLast((m) => m.machine_note || m.turn_error);
  return last ? { at: last.created_at, words: firstLine(last.body ?? "") } : null;
}
const cloudOf = (t: CoordinatorThreadIn, place?: CoordinatorAgentPlace) => (place?.cloud ? { cloud: { ...place.cloud, trouble: lastTrouble(t) } } : {});
const placeWords = (place?: CoordinatorAgentPlace) => ({ runs_in: place?.runs_in ? inboxRunsInWords(place.runs_in) : null, machine: place?.machine ?? null });

/**
 * One held thread, the same shape in every answer that has one (`list`, `show`, `person`, `coordinators --state`).
 * `show` and `person` add to it and never rename: each step, what the agent runs in; what the person has seen of it.
 */
export function threadOf(t: CoordinatorThreadIn, now: number) {
  const { doing, blocked_on } = doingOf(t);
  const list = t.steps?.steps ?? [];
  // The checklist itself, else the row's counts (a thread read only from its row).
  const counted = t.row?.steps_progress;
  const line = statusLineOf(t.entry);
  const corrected = correctedOf(t, now);
  return {
    id: t.entry.thread_id,
    name: threadName(t),
    state: stateOf(t, now),
    ...(t.entry.quiet_at ? { quiet: true } : {}),
    ...(corrected ? { corrected: { as: corrected.as, why: corrected.why ?? null, at: corrected.at } } : {}),
    how: t.entry.how,
    project: t.row?.project.name ?? t.thread?.project.name ?? null,
    agent: { host: t.agent?.host ?? t.owner?.host ?? null, session: t.agent ? (t.agent.live ? "live" : "ended") : null, doing, blocked_on, last_seen: t.agent?.last_seen_at ?? null },
    steps: list.length
      ? { done: list.filter((s) => s.status === "done").length, total: list.length, doing: list.find((s) => s.status === "doing")?.step ?? null }
      : counted && counted.total > 0
        ? { done: Math.min(counted.done, counted.total), total: counted.total, doing: null }
        : null,
    prs: activePulls(t).map((p) => ({ ref: p.label, state: p.state, checks: p.checks, checks_at: p.checks_at ?? null, review: p.review, merged_at: mergedAt(p), release: null })),
    questions: questionsOf(t)
      .filter(waiting)
      .map((q) => {
        const asked = messageOf(t, q.message_id)?.created_at ?? null;
        return { id: questionId(q), prompt: q.prompt, state: q.state, asked, age: since(asked, now), choices: (q.choices ?? []).map((choice) => choice.label), recommended: q.recommendation ?? null, since_asked: sinceAsked(t, asked ? Date.parse(asked) : now) };
      }),
    last_activity: lastActivity(t),
    line: line ? { text: line.text, set: line.at } : null,
  };
}
export type CoordinatorThreadOut = ReturnType<typeof threadOf>;

/** One thread's whole state (`show`). */
export function showOf(t: CoordinatorThreadIn, now: number, place?: CoordinatorAgentPlace) {
  const base = threadOf(t, now);
  const list = (t.steps?.steps ?? []).map((s) => ({ text: s.step, state: s.status }));
  return { ...base, agent: { ...base.agent, ...placeWords(place) }, ...cloudOf(t, place), steps: base.steps && { ...base.steps, list } };
}

/** Which agent runs it, what it runs in and what its session is doing (`agent`). */
export function agentOf(t: CoordinatorThreadIn, place?: CoordinatorAgentPlace) {
  const { doing, blocked_on } = doingOf(t);
  return { ...cloudOf(t, place), thread: t.entry.thread_id, host: t.agent?.host ?? t.owner?.host ?? null, session: t.agent ? (t.agent.live ? "live" : "ended") : null, ...placeWords(place), doing, blocked_on, last_seen: t.agent?.last_seen_at ?? null, how: t.entry.how };
}

/** The newest message the person had seen (the window's "New since you looked" boundary), and when it was written. */
function seenUpTo(thread: InboxThread | null): { seq: number; at: string | null } {
  if (!thread) return { seq: 0, at: null };
  const boundary = lookBoundary(thread) ?? 0;
  const seen = thread.messages.filter((m) => typeof m.seq === "number" && m.seq <= boundary).at(-1);
  return { seq: boundary, at: seen?.created_at ?? null };
}

/** The chat: the coordinator's session and its messages; its summary and its activity (what else it told the person). */
export interface CoordinatorChatIn {
  thread: InboxThread | null;
  session: string;
  /** The sessions that ran it before, after a switch: what they told the person was told. */
  former?: readonly string[];
  summary: { text: string; at: string } | null;
  activity: readonly InboxCoordinatorActivity[];
}

/** The person in the chat: the newest chat message they had seen, and their own last message there. */
export function chatPersonOf(chat: CoordinatorChatIn) {
  const seen = seenUpTo(chat.thread);
  const wrote = [...(chat.thread?.messages ?? [])].reverse().find((m) => isPersonAuthor(m.author) && words(m))?.created_at ?? null;
  const times = [seen.at, wrote].filter((x): x is string => !!x).sort();
  return { last_here: times.at(-1) ?? null, last_wrote: wrote };
}

type Told = { at: string; where: "chat" | "thread" | "summary" | "status_line"; words: string };

/**
 * What the person was last told about the thread, the latest of: the coordinator's newest chat message that names it
 * (its id, its name, or the message it hangs under); the newest agent message in the thread they had seen; its summary,
 * when a line of it names the thread; the thread's status line (now, or the last one its activity kept). A summary's
 * and a status line's `at` is when the coordinator wrote it: the Inbox does not keep when the person read it.
 * `gap`: the record cannot say whether more was told (an earlier summary's words are not kept; the activity is full).
 */
function lastTold(t: CoordinatorThreadIn, chat: CoordinatorChatIn): { told: Told | null; gap: boolean } {
  const name = threadName(t).toLowerCase();
  // Its PR labels (`#212`) name it too; a longer number (`#2120`) or a word around it (`x#212`) does not.
  const labels = activePulls(t).map((p) => new RegExp(`(?:^|[^\\w#!])${p.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`));
  const mentions = (text: string) => text.includes(t.entry.thread_id) || (name.length >= 4 && text.toLowerCase().includes(name)) || labels.some((re) => re.test(text));
  const names = (m: InboxMessageWire) => m.id === t.entry.from_message_id || mentions(m.body ?? "");
  const said = [...(chat.thread?.messages ?? [])].reverse().find((m) => m.author.kind === "agent" && (m.author.session === chat.session || chat.former?.includes(m.author.session ?? "")) && words(m) && names(m));
  const boundary = seenUpTo(t.thread).seq;
  const read = [...agentMessages(t)].reverse().find((m) => typeof m.seq === "number" && m.seq <= boundary);
  const summaryLine = chat.summary?.text.split("\n").find(mentions);
  const line = t.entry.status_line ?? chat.activity.filter((a) => a.kind === "status" && a.thread_id === t.entry.thread_id).at(-1) ?? null;
  const all: Told[] = [
    said ? { at: said.created_at, where: "chat", words: firstLine(said.body ?? "") } : null,
    read ? { at: read.created_at, where: "thread", words: firstLine(read.body ?? "") } : null,
    chat.summary && summaryLine ? { at: chat.summary.at, where: "summary", words: firstLine(summaryLine) } : null,
    line ? { at: line.at, where: "status_line", words: line.text } : null,
  ].filter((x): x is Told => x !== null);
  const summaryAt = chat.summary ? Date.parse(chat.summary.at) : Number.POSITIVE_INFINITY;
  const gap = chat.activity.length >= COORDINATOR_CAPS.activity || chat.activity.some((a) => a.kind === "summary" && Date.parse(a.at) < summaryAt);
  return { told: all.sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null, gap };
}

/**
 * The thread as the person knows it (`person`), with `would_wonder`: fixed rules, computed, no tokens.
 * - Merged, and nothing of the thread ever told to them (`lastTold` finds nothing and has no gap): "Merged #N <age> ago.
 *   They were never told." The Inbox keeps when it saw the merge, not when it happened, so anything told before that
 *   may have come after the merge: when anything was told, or the record has a gap, the line is not made.
 * - A question waiting on them more than a day with work done since, not passed up to them: "Asked <age> ago. The work
 *   moved on: …".
 * - An answer with no agent message, step or PR change after it for 2 hours: "They answered "…" <age> ago. Nothing since."
 * - A question replaced while their pick on it was not sent: "Their pick on "…" was never sent."
 * - A thread the coordinator started that needs them and that they never opened: "They have never opened this thread."
 */
export function personOf(t: CoordinatorThreadIn, chat: CoordinatorChatIn, now: number) {
  const seen = seenUpTo(t.thread);
  const { told, gap } = lastTold(t, chat);
  const passedUp = new Set((t.entry.passed_up ?? []).map((p) => p.id));
  const wonder: string[] = [];
  const state = stateOf(t, now);
  for (const p of activePulls(t)) {
    const at = mergedAt(p);
    if (at && !told && !gap) wonder.push(`Merged ${p.label} ${since(at, now)} ago. They were never told.`);
  }
  /** Answered, or replaced under a pick that was never sent; the waiting ones are the thread's `questions`. */
  const past = questionsOf(t).flatMap((q) => {
    const asked = messageOf(t, q.message_id)?.created_at ?? null;
    const askedAt = asked ? Date.parse(asked) : now;
    const base = { id: questionId(q), prompt: q.prompt, state: q.state, asked, age: since(asked, now) };
    if (waiting(q)) {
      const moved = sinceAsked(t, askedAt);
      const parts = [moved.steps_done ? `${moved.steps_done} step${moved.steps_done === 1 ? "" : "s"} done` : null, ...moved.prs, moved.messages ? `${moved.messages} message${moved.messages === 1 ? "" : "s"} from its agent` : null].filter((x): x is string => !!x);
      // Passed up, it is already put to them in the coordinator's chat.
      if (!passedUp.has(questionId(q)) && now - askedAt > WONDER_QUESTION_AGE_MS && parts.length) wonder.push(`Asked ${since(asked, now)} ago. The work moved on: ${parts.join(", ")}. Does the question still matter?`);
      return [];
    }
    if (q.state === "sent" || q.state === "answered_in_reply") {
      const at = answeredAt(t, q);
      const from = at ? Date.parse(at) : Number.NaN;
      const acted = Number.isFinite(from) && (agentMessages(t).some((m) => after(m.created_at, from)) || (t.steps?.steps ?? []).some((s) => after(s.at, from)) || activePulls(t).some((p) => after(mergedAt(p), from) || after(p.checks_at, from)));
      const answer = answerWords(q);
      // The coordinator's own answer (`answer`, picked by it): never "They answered".
      const byCoordinator = q.state === "sent" && isInboxCoordinatorPick(q.picked_by);
      if (!byCoordinator && Number.isFinite(from) && !acted && now - from >= WONDER_ANSWER_QUIET_MS) wonder.push(`They answered "${answer ?? "it"}" ${since(at, now)} ago. Nothing since.`);
      return [{ ...base, answered: at, answer, acted_on: Number.isFinite(from) ? acted : null, answered_by: byCoordinator ? ("coordinator" as const) : ("person" as const) }];
    }
    if (q.state === "superseded" && q.answer && q.revision > q.sent_revision) {
      wonder.push(`Their pick on "${firstLine(q.prompt, 120)}" was never sent.`);
      return [base];
    }
    return [];
  });
  const neverOpened = seen.seq === 0;
  if (t.entry.how !== "adopted" && neverOpened && (state === "needs_person" || questionsOf(t).some(waiting))) wonder.push("They have never opened this thread.");
  return {
    ...threadOf(t, now),
    seen_up_to: seen.at,
    never_opened: neverOpened,
    unseen: t.row?.unseen ?? 0,
    last_told: told,
    past_questions: past,
    would_wonder: wonder,
  };
}
