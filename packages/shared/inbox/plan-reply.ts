/**
 * The person's answer to an agent's plan (core inbox-plan-block.ts), checked for the store's Send
 * (`InboxStore.sendReply`, `InboxReplyInput.plan`): Start, Send back (the comments the reply carries), or Start anyway
 * (the go-ahead and those comments in one reply). It rides the ordinary reply, so it is delivered and wakes like any
 * reply, through the same window, phone door and linked-computer forward (person-only: the server's reply route).
 *
 * Pure: the store passes the thread and the facts it read.
 */

import {
  INBOX_PLAN_OUTCOMES,
  INBOX_PLAN_REFUSALS,
  inboxPlanReplyLead,
  inboxPlanStates,
  parseInboxPlanBlock,
  type InboxPlanOutcome,
  type InboxPlanResult,
} from "@plannotator/core/inbox-actions";
import { INBOX_STEP_TEXT_MAX, isInboxNote, type InboxMessage, type InboxSteps } from "@plannotator/core/inbox-types";
import { cutText } from "@plannotator/core/inbox-questions";
import { InboxError } from "./schema";

/** What the Send writes for a plan: the reply's `plan_result`, its lead line, and (Start) the checklist to set. */
export interface PlannedPlanReply {
  result: InboxPlanResult;
  lead: string;
  /** The steps to write as the agent's checklist, all todo; null to leave its checklist alone. */
  checklist: { step: string; status: "todo" }[] | null;
}

/** The plan's steps as checklist lines (the checklist's own length). */
export function planChecklistSteps(titles: readonly string[]): string[] {
  return titles.map((title) => cutText(title, INBOX_STEP_TEXT_MAX));
}

/**
 * `input.plan` checked against the message the reply answers: null without one. Refused (nothing written) when the
 * message holds no plan, when a newer version is in the thread, when the plan was already started or sent back (a
 * second Start), and for a Send back that carries nothing.
 */
export function planPlanReply(input: {
  raw: unknown;
  message: InboxMessage;
  thread: readonly InboxMessage[];
  /** How many of the person's comments the reply carries. */
  comments: number;
  /** The reply has words or feedback of its own. */
  carriesWords: boolean;
  /** The agent's checklist in this thread now. */
  steps: InboxSteps | null;
  at: string;
}): PlannedPlanReply | null {
  const { raw, message } = input;
  if (raw === undefined || raw === null) return null;
  const outcome = raw && typeof raw === "object" ? (raw as { outcome?: unknown }).outcome : undefined;
  if (typeof outcome !== "string" || !(INBOX_PLAN_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.outcome, { field: "plan" });
  }
  const plan = message.author.kind === "agent" ? parseInboxPlanBlock(message.body) : null;
  if (!plan) throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.no_plan, { field: "plan" });
  const state = inboxPlanStates(input.thread, isInboxNote).get(message.id);
  if (!state || state.state === "started" || state.state === "sent_back") throw new InboxError("plan_settled", INBOX_PLAN_REFUSALS.settled, { field: "plan" });
  if (state.state === "superseded") throw new InboxError("plan_superseded", INBOX_PLAN_REFUSALS.superseded, { field: "plan" });
  const kind = outcome as InboxPlanOutcome;
  if (kind === "send_back" && input.comments === 0 && !input.carriesWords) throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.nothing, { field: "plan" });
  const starts = kind !== "send_back";
  const lines = planChecklistSteps(plan.steps.map((s) => s.title));
  // The agent's own list in this thread with other steps is its own: Start leaves it alone.
  const had = (input.steps?.steps ?? []).map((s) => s.step);
  const same = had.length === lines.length && had.every((step, i) => step === lines[i]);
  const checklist = starts && (had.length === 0 || same) ? lines.map((step) => ({ step, status: "todo" as const })) : null;
  const result: InboxPlanResult = {
    message_id: message.id,
    outcome: kind,
    version: state.version,
    comments: input.comments,
    ...(starts ? { checklist: checklist !== null } : {}),
    at: input.at,
  };
  const lead = inboxPlanReplyLead({ outcome: kind, message_id: message.id, version: state.version, comments: input.comments, steps: lines.length, checklist: checklist !== null });
  return { result, lead, checklist };
}
