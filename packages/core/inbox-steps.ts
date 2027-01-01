/**
 * Thread steps (approval "inbox-thread-steps", 2026-11-03): the agent's plan
 * for the work in one thread, as the person should see it. One list per
 * (thread, agent session), sent whole each time (it replaces the last one).
 *
 * Steps are their own records (store.ts, `steps.jsonl`): nothing that routes,
 * lists, counts unread or notifies reads them. The window shows them behind
 * the foot's steps button while the person's Checklist switch is on
 * (Settings → Capabilities, config.json `inboxSteps`, on unless turned off);
 * agents send them whatever the switch says.
 *
 * Pure: no runtime APIs, so the window, the server and the tools share it.
 */

import type { InboxAuthor } from "./inbox-types";
import { normalizeInboxCardText } from "./inbox-cards";

/** A step's state: Linear's status shapes in the window. `waiting` is on the person; `dropped` says why in its note. */
export const INBOX_STEP_STATUSES = ["todo", "doing", "done", "waiting", "dropped"] as const;
export type InboxStepStatus = (typeof INBOX_STEP_STATUSES)[number];

/** The most steps one list holds. */
export const INBOX_STEPS_MAX = 12;
/** The most characters a step's text, or its note, holds. */
export const INBOX_STEP_TEXT_MAX = 80;

/** One step as stored and served. `at`: when it took its status (the done time the window shows). */
export interface InboxStep {
  step: string;
  status: InboxStepStatus;
  note: string | null;
  at: string;
  /**
   * For a waiting step: the open question or action item it waits on, `<message id>/<key>` (the shape of
   * send_message's `supersedes` and `done` refs, `parseInboxSupersedeRef`). The window's "Waiting on you ›" goes there
   * while it is open. Absent when the agent named none.
   */
  question?: string;
}

// `<message id>/<key>`, a key `q-` (a question) or `a-` (an action item): the one-item form of SUPERSEDE_REF_RE (inbox-questions.ts).
const INBOX_STEP_QUESTION_RE = /^msg_[0-9A-HJKMNP-TV-Z]{26}\/(?:q|a)-[0-9a-f]{8}(?:-\d{1,3})?$/;

/** A step's `question` as an agent may send it: trimmed, `<message id>/<key>`; null for anything else. */
export function inboxStepQuestionOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ref = value.trim();
  return INBOX_STEP_QUESTION_RE.test(ref) ? ref : null;
}

/**
 * Whose list it is: the session, or `<session>.<subagent id>` for a subagent's own (inbox-subagents.md), so a subagent's
 * list never takes its session's place. Null for an author with no session.
 */
export function inboxStepsAddress(author: InboxAuthor): string | null {
  if (author.kind !== "agent" || !author.session?.trim()) return null;
  const session = author.session.trim();
  const own = author.subagent ? `.${author.subagent.id}` : "";
  return own && !session.endsWith(own) ? session + own : session;
}

/** One agent session's steps in one thread. Its own record: a full snapshot per line, the last one current. */
export interface InboxSteps {
  /** `stp_…`, made on the session's first list in the thread and kept for its later ones. */
  id: string;
  project_id: string;
  thread_id: string;
  /** The session that keeps the list (an agent, with its session id); a subagent's own: its address, and who it is. */
  agent: Extract<InboxAuthor, { kind: "agent" }>;
  /** Empty once the agent cleared it. */
  steps: InboxStep[];
  updated_at: string;
  checked_at?: string;
}

/**
 * How fresh a list is, from the session's presence (never from the list's
 * age): `working` while a turn runs, `idle` while the session is there but
 * waits, `ended` once it is gone. The window turns the in-progress mark only
 * while working, and adds "as of <time>" once ended.
 */
export type InboxStepsPresence = "working" | "idle" | "ended";

/** A list as the window reads it: the record, with its session's presence now. */
export interface InboxStepsWire extends InboxSteps {
  presence: InboxStepsPresence;
}

/** Done of counted, where a dropped step does not count; the step in progress, if any. */
/** The order in which a thread's row counts its lists: the first with steps is the one it shows. */
export const inboxStepsNewestFirst = (a: Pick<InboxSteps, "id" | "updated_at">, b: Pick<InboxSteps, "id" | "updated_at">): number =>
  b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id);

export interface InboxStepsProgress {
  done: number;
  total: number;
  doing: string | null;
  waiting: boolean;
}

export function inboxStepsProgress(steps: readonly Pick<InboxStep, "step" | "status">[]): InboxStepsProgress {
  const counted = steps.filter((step) => step.status !== "dropped");
  return {
    done: counted.filter((step) => step.status === "done").length,
    total: counted.length,
    doing: counted.find((step) => step.status === "doing")?.step ?? null,
    waiting: counted.some((step) => step.status === "waiting"),
  };
}

export const INBOX_STEPS_STALE_MS = 24 * 60 * 60_000;
/** A step that waits on the person: only they can move it, but one they settled elsewhere must not stand for ever. */
export const INBOX_STEPS_WAITING_STALE_MS = 3 * INBOX_STEPS_STALE_MS;

export interface InboxStepsLeftOpen {
  days: number;
  open: { step: string; status: InboxStepStatus }[];
}

type InboxStepsDated = Pick<InboxSteps, "steps" | "updated_at" | "checked_at">;
/** How long the list was neither changed nor sent again. */
const quietFor = (record: InboxStepsDated, now: number) => now - Math.max(Date.parse(record.updated_at), Date.parse(record.checked_at ?? "") || 0);

/** The same list sent again is worth noting (`checked_at`): it is a day old and has an open step, waiting ones too, whose 3 days start anew. */
export const inboxStepsCheckedAgain = (record: InboxStepsDated, now: number): boolean =>
  quietFor(record, now) >= INBOX_STEPS_STALE_MS && record.steps.some((step) => step.status !== "done" && step.status !== "dropped");

export function inboxStepsLeftOpen(record: InboxStepsDated, now: number): InboxStepsLeftOpen | null {
  const changed = Date.parse(record.updated_at);
  const quiet = quietFor(record, now);
  if (!(quiet >= INBOX_STEPS_STALE_MS)) return null;
  const open = record.steps.filter((step) => step.status === "todo" || step.status === "doing" || (step.status === "waiting" && quiet >= INBOX_STEPS_WAITING_STALE_MS)).map(({ step, status }) => ({ step, status }));
  return open.length > 0 ? { days: Math.floor((now - changed) / INBOX_STEPS_STALE_MS), open } : null;
}

const INBOX_STEP_STATUS_ALIASES: Readonly<Record<string, InboxStepStatus>> = {
  active: "doing",
  in_progress: "doing",
  "in-progress": "doing",
  "in progress": "doing",
  pending: "todo",
  completed: "done",
  complete: "done",
  skipped: "dropped",
};

/** A status as an agent may send it: trimmed, any case, or a common other word for one (`in_progress`, `pending`, `completed`, `skipped`). Anything else is refused by the caller. */
export function inboxStepStatusOf(value: unknown): InboxStepStatus | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if ((INBOX_STEP_STATUSES as readonly string[]).includes(key)) return key as InboxStepStatus;
  return Object.hasOwn(INBOX_STEP_STATUS_ALIASES, key) ? INBOX_STEP_STATUS_ALIASES[key]! : null;
}

/**
 * An agent's list made the stored one, or a refusal naming the field. Each
 * item `{ step, status, note?, question? }` (`question`: `<message id>/<key>`); at most INBOX_STEPS_MAX of them, each text
 * and note one line of at most INBOX_STEP_TEXT_MAX characters. A step that
 * keeps its text and status keeps its `at` from `previous`; any other takes
 * `at`. An empty list clears the session's steps.
 */
export function normalizeInboxSteps(value: unknown, previous: readonly InboxStep[], at: string): { steps: InboxStep[] } | { error: string; field: string } {
  if (!Array.isArray(value)) return { error: "steps: the whole list, an array of { step, status, note?, question? }.", field: "steps" };
  if (value.length > INBOX_STEPS_MAX) return { error: `steps: at most ${INBOX_STEPS_MAX} steps (this list has ${value.length}).`, field: "steps" };
  const steps: InboxStep[] = [];
  for (const [index, raw] of value.entries()) {
    const where = `steps[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: `${where}: an object { step, status, note?, question? }.`, field: where };
    const item = raw as Record<string, unknown>;
    for (const key of Object.keys(item)) {
      if (key !== "step" && key !== "status" && key !== "note" && key !== "question") return { error: `${where}.${key}: a step takes step, status, note and question only.`, field: `${where}.${key}` };
    }
    const text = normalizeInboxCardText(item.step, `${where}.step`, INBOX_STEP_TEXT_MAX);
    if ("error" in text) return { error: text.error, field: `${where}.step` };
    const status = inboxStepStatusOf(item.status);
    if (!status) return { error: `${where}.status: one of ${INBOX_STEP_STATUSES.join(", ")}.`, field: `${where}.status` };
    let note: string | null = null;
    if (item.note !== undefined && item.note !== null && !(typeof item.note === "string" && item.note.trim() === "")) {
      const checked = normalizeInboxCardText(item.note, `${where}.note`, INBOX_STEP_TEXT_MAX);
      if ("error" in checked) return { error: checked.error, field: `${where}.note` };
      note = checked.text;
    }
    let question: string | null = null;
    if (item.question !== undefined && item.question !== null && !(typeof item.question === "string" && item.question.trim() === "")) {
      question = inboxStepQuestionOf(item.question);
      if (!question) return { error: `${where}.question: the open question or action item it waits on, "<message id>/<key>" (as read_thread names it, e.g. msg_…/q-1a2b3c4d).`, field: `${where}.question` };
    }
    const before = previous.find((step) => step.step === text.text);
    steps.push({ step: text.text, status, note, at: before && before.status === status ? before.at : at, ...(question ? { question } : {}) });
  }
  return { steps };
}

/** Whether two lists read the same (their times aside): a call that changes nothing writes nothing. */
export function sameInboxSteps(a: readonly InboxStep[], b: readonly InboxStep[]): boolean {
  return a.length === b.length && a.every((step, i) => step.step === b[i]!.step && step.status === b[i]!.status && step.note === b[i]!.note && (step.question ?? null) === (b[i]!.question ?? null));
}

/** Whether a stored record reads as one (a line an older or broken writer left is skipped). */
export function isInboxStepsRecord(value: unknown): value is InboxSteps {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<InboxSteps>;
  return (
    typeof record.id === "string" &&
    typeof record.project_id === "string" &&
    typeof record.thread_id === "string" &&
    record.agent?.kind === "agent" &&
    typeof record.agent.session === "string" &&
    Array.isArray(record.steps) &&
    // Every entry a step as the store writes them: one malformed entry would break the session's later calls.
    record.steps.every(isStoredStep) &&
    typeof record.updated_at === "string"
  );
}

function isStoredStep(value: unknown): value is InboxStep {
  if (!value || typeof value !== "object") return false;
  const step = value as Partial<InboxStep>;
  return (
    typeof step.step === "string" &&
    (INBOX_STEP_STATUSES as readonly unknown[]).includes(step.status) &&
    (step.note === null || typeof step.note === "string") &&
    (step.question === undefined || typeof step.question === "string") &&
    typeof step.at === "string"
  );
}

/**
 * What the live sessions moving changed besides the list, on `event: deliveries`: the threads whose run line, or
 * a member of whose swarm, moved, and the presence of the steps lists somebody read, by thread and list.
 */
export interface InboxMoved {
  runs: string[];
  steps: Record<string, Record<string, InboxStepsPresence>>;
}

/** Another computer's frame read as one; null: an older Inbox's, which does not say. */
export function inboxMovedOf(value: unknown): InboxMoved | null {
  const said = value as Partial<InboxMoved> | null;
  if (!said || !Array.isArray(said.runs) || !said.steps || typeof said.steps !== "object") return null;
  const steps: InboxMoved["steps"] = {};
  for (const [thread, lists] of Object.entries(said.steps)) {
    if (!lists || typeof lists !== "object") return null;
    steps[thread] = Object.fromEntries(Object.entries(lists).filter(([, presence]) => presence === "working" || presence === "idle" || presence === "ended"));
  }
  return { runs: said.runs.filter((id): id is string => typeof id === "string"), steps };
}

/** Two moves told as one: the later presence stands. */
export function inboxMovedBoth(a: InboxMoved, b: InboxMoved): InboxMoved {
  const steps = { ...a.steps };
  for (const [thread, lists] of Object.entries(b.steps)) steps[thread] = { ...steps[thread], ...lists };
  return { runs: [...new Set([...a.runs, ...b.runs])], steps };
}
