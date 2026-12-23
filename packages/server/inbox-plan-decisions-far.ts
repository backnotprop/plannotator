/**
 * A plan card's Start or Send back carrying switched key decisions (`plan.decisions`, core inbox-plan-decisions.ts),
 * pressed here on a linked computer's thread. That computer's store checks the switches and tells the agent; one from
 * before them would drop `plan.decisions` and start the plan with the agent's own picks. So a press that carries a
 * switch to a computer whose list lacks the mark `plan-decisions` is refused here, nothing sent, with the words every
 * such refusal uses ("Update Plannotator on <name>: …"). A press with no switch goes as before.
 */
import { InboxError } from "@plannotator/shared/inbox/schema";

/** The mark an Inbox that takes a plan's switched decisions lists (core inbox-types `INBOX_LINKED_MARKS`). */
export const PLAN_DECISIONS_MARK = "plan-decisions";

/**
 * Throws `machine_needs_update` for a reply that carries switched decisions to a computer whose list (when this Inbox
 * holds one) does not take them. `marks`: that computer's list's marks, or null while none was read.
 */
export function checkPlanDecisionsFar(body: Record<string, unknown>, marks: readonly string[] | null | undefined, name: string): void {
  const plan = body.plan && typeof body.plan === "object" ? (body.plan as { decisions?: unknown }) : null;
  if (!plan || !Array.isArray(plan.decisions) || plan.decisions.length === 0 || !marks || marks.includes(PLAN_DECISIONS_MARK)) return;
  throw new InboxError("machine_needs_update", `Update Plannotator on ${name}: it cannot take a plan's switched decisions yet. Nothing was sent.`);
}
