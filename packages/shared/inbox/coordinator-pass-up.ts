// What became of a passed-up item is read from the thread, never stored: the thread is its one source of truth.
import { inboxPlanStates, type InboxPlanMessageLike } from "@plannotator/core/inbox-plan-block";
import { isInboxCoordinatorPick, isInboxNote, type InboxQuestion, isPersonAuthor } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorPassedUp } from "./coordinator-types";

export interface PassedUpThread {
  messages: readonly (InboxPlanMessageLike & { questions?: readonly InboxQuestion[] | null; coordinator_note?: { kind: string; coordinator: string } | null; author: { kind: string } })[];
}

/**
 * `replaced`: the question superseded or a newer plan; `closed`: an archive or Mark read closed the question unanswered;
 * `gone`: no longer in the thread. A plan the person replied to in words is answered, by them.
 */
export type PassedUpState = { state: "waiting" | "replaced" | "closed" | "gone" } | { state: "answered"; answered_by: "person" | "coordinator" };

export type PassedUpNow = InboxCoordinatorPassedUp & PassedUpState;

export const questionParts = (id: string): { message: string; key: string } | null => {
  const at = id.indexOf("/");
  return at > 0 && at < id.length - 1 ? { message: id.slice(0, at), key: id.slice(at + 1) } : null;
};

export function passedUpNow(item: InboxCoordinatorPassedUp, thread: PassedUpThread | null): PassedUpNow {
  const out = (state: "waiting" | "replaced" | "closed" | "gone"): PassedUpNow => ({ ...item, state });
  const answered = (by: "person" | "coordinator"): PassedUpNow => ({ ...item, state: "answered", answered_by: by });
  const messages = thread?.messages ?? [];
  if (item.kind === "question") {
    const parts = questionParts(item.id);
    const q = parts ? messages.find((m) => m.id === parts.message)?.questions?.find((x) => x.key === parts.key) : undefined;
    if (!q) return out("gone");
    if (q.state === "open" || q.state === "picked") return out("waiting");
    if (q.state === "superseded") return out("replaced");
    if (q.state === "closed") return out("closed");
    return answered(q.state === "sent" && isInboxCoordinatorPick(q.picked_by) ? "coordinator" : "person");
  }
  const plan = inboxPlanStates(messages, isInboxNote).get(item.id);
  if (!plan) return out("gone");
  if (plan.state === "open" && !plan.replied) return out("waiting");
  if (plan.state === "open") return answered("person");
  if (plan.state === "superseded") return out("replaced");
  const index = messages.findIndex((m) => m.id === item.id);
  const reply = messages.slice(index + 1).find((m) => isPersonAuthor(m.author) && m.plan_result?.message_id === item.id);
  return answered(reply?.coordinator_note?.kind === "plan" ? "coordinator" : "person");
}

/** DRAFT words: the owner approves them. */
export function passedUpLine(p: PassedUpNow): string {
  const now = p.state === "answered" ? (p.answered_by === "coordinator" ? "answered by you" : "answered by the person") : { waiting: "waiting on the person", replaced: "replaced by a newer one", closed: "closed without an answer", gone: "no longer in the thread" }[p.state];
  return `${p.as ? `asked by you as ${p.as}` : "passed up"} ${p.kind} ${p.id}, ${now}: ${p.prompt}${p.why ? ` (why: ${p.why})` : ""}`;
}
