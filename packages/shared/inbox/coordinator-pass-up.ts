/**
 * A worker's question or plan the coordinator passed up to the person (`plannotator inbox coordinator pass-up`,
 * docs/agent-guides/inbox-coordinator.md): the record's item, read and cleaned as every coordinator field is, and what
 * became of it since, read from the question or the plan (never stored). Pure, so the file store, the commands' route
 * and the tests share it.
 */
import { inboxPlanStates, type InboxPlanMessageLike } from "@plannotator/core/inbox-plan-block";
import { isInboxCoordinatorPick, isInboxNote, type InboxQuestion } from "@plannotator/core/inbox-types";
import { cleanLine } from "./coordinator-fields";
import type { InboxCoordinatorPassedUp } from "./coordinator-types";

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** One passed-up item from the file, cleaned; null when it is not one. Fields this build does not know are kept. */
export function passedUpOf(value: unknown): InboxCoordinatorPassedUp | null {
  const p = value as Partial<InboxCoordinatorPassedUp> | null;
  if (!p || typeof p !== "object" || !isText(p.id) || !isText(p.at) || (p.kind !== "question" && p.kind !== "plan")) return null;
  // The whole text, never cut (the owner, 2026-12-14: "no limits anywhere"); flags keep their caps.
  const prompt = cleanLine(p.prompt, Number.POSITIVE_INFINITY);
  if (!prompt) return null;
  return {
    ...p,
    id: p.id,
    kind: p.kind,
    why: cleanLine(p.why, Number.POSITIVE_INFINITY),
    prompt,
    from_message_id: isText(p.from_message_id) ? p.from_message_id : null,
    at: p.at,
  };
}

/** A thread's messages as the commands read them (the window's thread: questions with their state). */
export interface PassedUpThread {
  messages: readonly (InboxPlanMessageLike & { questions?: readonly InboxQuestion[] | null; coordinator_note?: { kind: string; coordinator: string } | null; author: { kind: string } })[];
}

/**
 * What became of a passed-up item: `waiting` (still open on the person), `answered` (by the person, or by the
 * coordinator itself), `replaced` (a newer version of the plan, or the question superseded) or `gone` (not in the
 * thread now).
 */
export type PassedUpState = "waiting" | "answered" | "replaced" | "gone";

export interface PassedUpNow extends InboxCoordinatorPassedUp {
  state: PassedUpState;
  /** Answered since it was passed up. */
  answered: boolean;
  /** Who answered it, when it was answered: the coordinator only when its own answer did. */
  answered_by: "person" | "coordinator" | null;
}

/** A question's id split into its message and key; null when it is not one. */
export const questionParts = (id: string): { message: string; key: string } | null => {
  const at = id.indexOf("/");
  return at > 0 && at < id.length - 1 ? { message: id.slice(0, at), key: id.slice(at + 1) } : null;
};

/** The item with what became of it, read from the thread now. */
export function passedUpNow(item: InboxCoordinatorPassedUp, thread: PassedUpThread | null): PassedUpNow {
  const out = (state: PassedUpState, by: "person" | "coordinator" | null = null): PassedUpNow => ({ ...item, state, answered: state === "answered", answered_by: state === "answered" ? by : null });
  const messages = thread?.messages ?? [];
  if (item.kind === "question") {
    const parts = questionParts(item.id);
    const q = parts ? messages.find((m) => m.id === parts.message)?.questions?.find((x) => x.key === parts.key) : undefined;
    if (!q) return out("gone");
    if (q.state === "open" || q.state === "picked") return out("waiting");
    if (q.state === "superseded") return out("replaced");
    return out("answered", q.state === "sent" && isInboxCoordinatorPick(q.picked_by) ? "coordinator" : "person");
  }
  const plan = inboxPlanStates(messages, isInboxNote).get(item.id);
  if (!plan) return out("gone");
  if (plan.state === "open") return out("waiting");
  if (plan.state === "superseded") return out("replaced");
  const index = messages.findIndex((m) => m.id === item.id);
  const reply = messages.slice(index + 1).find((m) => m.author.kind === "person" && m.plan_result?.message_id === item.id);
  return out("answered", reply?.coordinator_note?.kind === "plan" ? "coordinator" : "person");
}

/** The plain line `list`, `show` and `person` print for one item (agent-facing: DRAFT words, the owner approves them). */
export function passedUpLine(p: PassedUpNow): string {
  const now = p.state === "answered" ? (p.answered_by === "coordinator" ? "answered by you" : "answered by the person") : p.state === "waiting" ? "waiting on the person" : p.state === "replaced" ? "replaced by a newer one" : "no longer in the thread";
  return `passed up ${p.kind} ${p.id}, ${now}: ${p.prompt}${p.why ? ` (why: ${p.why})` : ""}`;
}
