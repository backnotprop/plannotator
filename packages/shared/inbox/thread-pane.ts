/**
 * The thread pane's model ("Work and decisions" beside an open thread): its three tabs built only from what the
 * window already holds for the thread. Nothing is recorded for it and no route serves it.
 *
 * - Working on: the thread's checklists (each agent session's `steps`, `useThreadSteps`), each step with its status,
 *   its note and the time it took that status (`at`: a step the agent rewords starts its time again). Offered only
 *   while the window shows checklists (Settings → Checklist); offered with no list, it is the empty state.
 * - Waiting on you: the foot's open questions and open action items (`threadOpenQuestions`, `threadOpenActions`,
 *   handed in exactly as the foot has them, so the two lists hold the same rows), oldest first. A question picked in
 *   the person's draft stays listed (`draft`); the window's counts leave it out, as the foot's button does.
 * - Decided: the questions the person answered, newest answer first: an answer sent (choices, Other, words, a note,
 *   Skip) by Decision data's fate (`decisionFateOf`, the decision export's rule), and an answer the asking agent took
 *   from the person's own reply (`answered_in_reply`), its quoted sentence the answer. Replaced, withdrawn, set aside
 *   (Mark read) and archive-closed questions are not decisions; Reopen clears `answered_in_reply`, so the question
 *   is open again and only the foot's list (Waiting on you) has it. Action items are not decisions.
 *
 * Pure and browser-safe: the window imports it (`@plannotator/shared/inbox/thread-pane`).
 */
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import type { OpenActionItem, OpenQuestion } from "@plannotator/core/inbox-open-questions";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import {
  inboxStepsProgress,
  readInboxQuestionKind,
  type InboxAuthor,
  type InboxMessageWire,
  type InboxQuestion,
  type InboxStepStatus,
  type InboxStepsPresence,
  type InboxStepsWire,
} from "@plannotator/core/inbox-types";
import { decisionFateOf, ms } from "../../core/inbox-decision-rules";

export type ThreadPaneTab = "working" | "waiting" | "decided";

/**
 * The default tab when opening "Work and decisions" (config.json `inboxThreadPaneTab`):
 * - `"last"` (unset/default): the tab last used in this browser, else Waiting on you when something waits, else the first offered.
 * - `"working"` | `"waiting"` | `"decided"`: always open on that tab when offered (falling back when unavailable).
 */
export type ThreadPaneDefaultTab = "last" | ThreadPaneTab;

export const THREAD_PANE_DEFAULT_TABS: readonly ThreadPaneDefaultTab[] = ["last", "working", "waiting", "decided"];

/** Parse config.json `inboxThreadPaneTab` (or a wire value) leniently: anything unknown falls back to `"last"`. */
export function parseThreadPaneDefaultTab(value: unknown): ThreadPaneDefaultTab {
  return value === "working" || value === "waiting" || value === "decided" ? value : "last";
}

export type ThreadPaneAgent = Extract<InboxAuthor, { kind: "agent" }>;

/** A card to jump to: the thread's own `jumpTo` takes it (a question's card, or an action item's checklist row). */
export interface ThreadPaneCardTarget {
  kind: "question" | "action";
  messageId: string;
  key: string;
}

// ── Working on ──

export interface ThreadPaneStep {
  step: string;
  status: InboxStepStatus;
  /** Why it was dropped, or the agent's note; null for none. */
  note: string | null;
  /** When it took its status (ISO): "since 11:20 AM", or a done step's time. */
  since: string;
}

/** One agent session's checklist. Several sessions keep one list each; the window's `stepsListLabels` names them. */
export interface ThreadPaneChecklist {
  /** `stp_…`. */
  id: string;
  agent: ThreadPaneAgent;
  presence: InboxStepsPresence;
  updatedAt: string;
  /** Every step, in the agent's order. */
  steps: ThreadPaneStep[];
  /** Done of total, dropped steps not counted (`inboxStepsProgress`). */
  done: number;
  total: number;
  /** The newest done step's time, or null when none is done. */
  lastDoneAt: string | null;
  /** Steps still to do: todo, doing and waiting. */
  remaining: number;
}

export interface ThreadPaneWorking {
  /** False while the window hides checklists: the tab is not offered. */
  offered: boolean;
  /** Lists with steps, in the order handed in (the server's: latest first); a cleared list is left out. */
  lists: ThreadPaneChecklist[];
  /** Steps still to do across the lists. */
  count: number;
}

// ── Waiting on you ──

export interface ThreadPaneWaitingItem {
  kind: "question" | "action";
  /** `<message id>/<key>`. */
  id: string;
  target: ThreadPaneCardTarget;
  prompt: string;
  /** The asking message's time (ISO). */
  askedAt: string;
  askedBy: ThreadPaneAgent | null;
  /** The `Stopped:` line, or null. */
  stopped: string | null;
  /** The `Holds up:` names; empty for none. */
  holdsUp: string[];
  /** A question picked in the person's draft and not sent yet. */
  draft: boolean;
  /** A launched agent's permission prompt. */
  permission: boolean;
}

export interface ThreadPaneWaiting {
  /** The rows listed, draft picks included (the foot's button counts those not picked: `threadPaneWaitingCount`). */
  count: number;
  /** Oldest first; a message's asks in their order. */
  items: ThreadPaneWaitingItem[];
}

// ── Decided ──

/**
 * What the person answered: on the card (`answer`: the picked choices' labels, Other, the words of a text question,
 * a note; any may be empty, so a note alone is an answer), Skip (`skipped`, with its note), or in their own reply
 * (`in_reply`: the sentence the agent quoted from it).
 */
export type ThreadPaneAnswer =
  | { kind: "answer"; selected: string[]; other: string | null; text: string | null; note: string | null }
  | { kind: "skipped"; note: string | null }
  | { kind: "in_reply"; quote: string; replyId: string };

export interface ThreadPaneDecision {
  /** `<message id>/<key>`. */
  id: string;
  target: ThreadPaneCardTarget;
  prompt: string;
  questionKind: "single" | "multi" | "text";
  askedAt: string;
  askedBy: ThreadPaneAgent | null;
  answer: ThreadPaneAnswer;
  /**
   * When the answer was sent: the reply's time (the reply that carried it, or the reply the agent quoted). Falls back
   * to the pick's time, or the mark's, when that reply is not in the thread; null when no time is known.
   */
  answeredAt: string | null;
  /** The person's reply the answer was taken from (`in_reply`), to jump to; else null. */
  reply: { kind: "message"; messageId: string } | null;
  permission: boolean;
}

export interface ThreadPaneDecided {
  count: number;
  /** Newest answer first; answers sent together read in the reverse of the thread's order, as a timeline does. */
  items: ThreadPaneDecision[];
}

// ── The model ──

export interface ThreadPaneInput {
  /** The thread's messages as the window holds them (`questions`, and `actions` where the window moved them). */
  messages: readonly InboxMessageWire[];
  /** The foot's lists, as the thread draws them (picks still saving applied; none while the thread is archived). */
  open: { questions: readonly OpenQuestion[]; actions: readonly OpenActionItem[] };
  /** Whether the window shows checklists (Settings → Checklist), and the thread's lists (`useThreadSteps`). */
  checklist: { shown: boolean; lists: readonly InboxStepsWire[] };
}

export interface ThreadPaneModel {
  working: ThreadPaneWorking;
  waiting: ThreadPaneWaiting;
  decided: ThreadPaneDecided;
  /** Whether the thread has anything for the pane: a checklist shown, an open ask, or a decision. */
  offered: boolean;
  /** The tabs offered, in their order. */
  tabs: ThreadPaneTab[];
}

const agentOf = (message: InboxMessageWire | undefined): ThreadPaneAgent | null => (message?.author.kind === "agent" ? message.author : null);
/**
 * A launched agent's permission prompt, by the foot's own rule (OpenQuestions.tsx: the question's `asked_by_agent_id`,
 * the asking session as the store wrote it), so the pane and the foot can differ by exactly these prompts.
 */
const isPermission = (q: InboxQuestion): boolean => isInboxPermissionSession(q.asked_by_agent_id);
/** A time to sort by: an unreadable one sorts as the oldest. */
const sortTime = (at: string | null): number => ms(at) ?? Number.NEGATIVE_INFINITY;

export function threadPaneWorking(checklist: ThreadPaneInput["checklist"]): ThreadPaneWorking {
  if (!checklist.shown) return { offered: false, lists: [], count: 0 };
  const lists = checklist.lists
    .filter((list) => list.steps.length > 0)
    .map((list): ThreadPaneChecklist => {
      const { done, total } = inboxStepsProgress(list.steps);
      const doneTimes = list.steps.filter((s) => s.status === "done").map((s) => s.at);
      const lastDoneAt = doneTimes.reduce<string | null>((latest, at) => (latest === null || sortTime(at) > sortTime(latest) ? at : latest), null);
      return {
        id: list.id,
        agent: list.agent,
        presence: list.presence,
        updatedAt: list.updated_at,
        steps: list.steps.map((s) => ({ step: s.step, status: s.status, note: s.note, since: s.at })),
        done,
        total,
        lastDoneAt,
        remaining: list.steps.filter((s) => s.status === "todo" || s.status === "doing" || s.status === "waiting").length,
      };
    });
  return { offered: true, lists, count: lists.reduce((sum, list) => sum + list.remaining, 0) };
}

export function threadPaneWaiting(messages: readonly InboxMessageWire[], open: ThreadPaneInput["open"]): ThreadPaneWaiting {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const place = new Map(messages.map((m, index) => [m.id, index]));
  const item = (kind: "question" | "action", ask: OpenQuestion | OpenActionItem, q: InboxQuestion, draft: boolean): ThreadPaneWaitingItem & { order: [number, number] } => {
    const message = byId.get(ask.messageId);
    return {
      kind,
      id: ask.id,
      target: { kind, messageId: ask.messageId, key: ask.key },
      prompt: ask.prompt,
      askedAt: ask.at,
      askedBy: agentOf(message),
      stopped: q.stopped,
      holdsUp: [...q.holds_up],
      draft,
      permission: isPermission(q),
      // A message's questions before its action items, as the thread draws them.
      order: [place.get(ask.messageId) ?? Number.MAX_SAFE_INTEGER, (kind === "action" ? 10_000 : 0) + q.position],
    };
  };
  const items = [...open.questions.map((q) => item("question", q, q.question, q.picked)), ...open.actions.map((a) => item("action", a, a.action, false))]
    .sort((a, b) => sortTime(a.askedAt) - sortTime(b.askedAt) || a.order[0] - b.order[0] || a.order[1] - b.order[1])
    .map(({ order: _order, ...rest }) => rest);
  return { count: items.length, items };
}

/**
 * What waits on the person, as the foot's button counts it: every row but a draft pick (its answer is the draft's to
 * send). Handed the rows the window shows (permission prompts left out), it is the foot's count less exactly those.
 */
export function threadPaneWaitingCount(items: readonly Pick<ThreadPaneWaitingItem, "draft">[]): number {
  return items.filter((item) => !item.draft).length;
}

/** The decision a question is, or null when it is not one. */
function decisionOf(message: InboxMessageWire, q: InboxQuestion, byId: ReadonlyMap<string, InboxMessageWire>): ThreadPaneDecision | null {
  const kind = readInboxQuestionKind(q.kind);
  if (kind === "unknown" || kind === "action") return null;
  const base = {
    id: `${message.id}/${q.key}`,
    target: { kind: "question" as const, messageId: message.id, key: q.key },
    prompt: q.prompt,
    questionKind: kind,
    askedAt: message.created_at,
    askedBy: agentOf(message),
    permission: isPermission(q),
  };
  const fate = decisionFateOf(q, q.set_aside_at != null, () => false);
  const marked = q.answered_in_reply;
  if (marked && fate === "archived") {
    return { ...base, answer: { kind: "in_reply", quote: marked.quote, replyId: marked.reply_id }, answeredAt: byId.get(marked.reply_id)?.created_at ?? marked.at ?? null, reply: { kind: "message", messageId: marked.reply_id } };
  }
  if ((fate !== "answered" && fate !== "skipped") || !q.answer) return null;
  const answeredAt = (q.sent_reply_id ? byId.get(q.sent_reply_id)?.created_at : undefined) ?? q.picked_at ?? null;
  const a = q.answer;
  const answer: ThreadPaneAnswer =
    fate === "skipped"
      ? { kind: "skipped", note: a.note ?? null }
      : { kind: "answer", selected: [...a.selected], other: a.other ?? null, text: a.text ?? null, note: a.note ?? null };
  return { ...base, answer, answeredAt, reply: null };
}

export function threadPaneDecided(messages: readonly InboxMessageWire[]): ThreadPaneDecided {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const found: { decision: ThreadPaneDecision; order: number }[] = [];
  for (const message of messages) {
    if (!isAgentAuthor(message.author)) continue;
    for (const q of message.questions ?? []) {
      const decision = decisionOf(message, q, byId);
      if (decision) found.push({ decision, order: found.length });
    }
  }
  const items = found.sort((a, b) => sortTime(b.decision.answeredAt) - sortTime(a.decision.answeredAt) || b.order - a.order).map((entry) => entry.decision);
  return { count: items.length, items };
}

/** The pane's three tabs for one thread. */
export function threadPaneModel(input: ThreadPaneInput): ThreadPaneModel {
  const working = threadPaneWorking(input.checklist);
  const waiting = threadPaneWaiting(input.messages, input.open);
  const decided = threadPaneDecided(input.messages);
  const tabs: ThreadPaneTab[] = [...(working.offered ? (["working"] as const) : []), "waiting", "decided"];
  return { working, waiting, decided, offered: working.lists.length > 0 || waiting.count > 0 || decided.count > 0, tabs };
}
