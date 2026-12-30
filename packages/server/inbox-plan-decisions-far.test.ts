/**
 * A plan's switched decisions sent to a linked computer (inbox-plan-decisions-far.ts). What regresses: a computer from
 * before the switches drops `plan.decisions` and starts the plan with the agent's picks while the person thinks it
 * carries their change; or a press with no switch (or to a computer that takes them) being refused; or this Inbox no
 * longer listing the mark, so newer computers refuse its presses.
 */
import { expect, test } from "bun:test";
import { INBOX_LINKED_MARKS } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { checkPlanDecisionsFar, PLAN_DECISIONS_MARK } from "./inbox-plan-decisions-far";

const switched = { plan: { outcome: "start", message_id: "msg_1", decisions: [{ key: 1, to: "Adaptive size per upload" }] } };

const refusal = (run: () => void): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof InboxError) return `${error.code}: ${error.message}`;
    throw error;
  }
};

test("a switch to a computer whose list lacks the mark is refused, nothing sent; the rest go", () => {
  expect(refusal(() => checkPlanDecisionsFar(switched, ["tags", "decisions"], "Laptop"))).toBe("machine_needs_update: Update Plannotator on Laptop: it cannot take a plan's switched decisions yet. Nothing was sent.");
  expect(refusal(() => checkPlanDecisionsFar(switched, [PLAN_DECISIONS_MARK], "Laptop"))).toBeNull();
  expect(refusal(() => checkPlanDecisionsFar({ plan: { outcome: "start", message_id: "msg_1" } }, ["tags"], "Laptop"))).toBeNull();
  expect(refusal(() => checkPlanDecisionsFar({ plan: { outcome: "start", decisions: [] } }, ["tags"], "Laptop"))).toBeNull();
  expect(refusal(() => checkPlanDecisionsFar({ words: "hi" }, ["tags"], "Laptop"))).toBeNull();
  // No list read yet: nothing to judge by, so it goes (that computer's own route still checks it).
  expect(refusal(() => checkPlanDecisionsFar(switched, null, "Laptop"))).toBeNull();
});

test("this Inbox lists the mark, so a newer linked computer sends it switches", () => {
  expect(INBOX_LINKED_MARKS as readonly string[]).toContain(PLAN_DECISIONS_MARK);
});
