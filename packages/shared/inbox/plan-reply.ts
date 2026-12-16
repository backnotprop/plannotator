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
  inboxPlanChecklistLine,
  inboxPlanDecisionChanges,
  inboxPlanReplyLead,
  inboxPlanStates,
  parseInboxPlanBlock,
  type InboxPlanOutcome,
  type InboxPlanResult,
} from "@plannotator/core/inbox-actions";
import { INBOX_STEP_TEXT_MAX, inboxStepsAddress, isInboxNote, type InboxAddressee, type InboxAuthor, type InboxMessage, type InboxSteps } from "@plannotator/core/inbox-types";
import type { InboxAnnotationRecord } from "@plannotator/core/inbox-attachments";
import { InboxError } from "./schema";

/** What the Send writes for a plan: the reply's `plan_result`, its lead line, and (Start) the checklist to set. */
export interface PlannedPlanReply {
  /** The agent message that holds the plan (the reply may answer a later message of that session). */
  plan: InboxMessage;
  /** The reply's `plan_result` but its `at`: the store stamps it with the reply's own time (no clock read of its own). */
  result: Omit<InboxPlanResult, "at">;
  lead: string;
  /** The steps to write as the agent's checklist, all todo; null to leave its checklist alone. */
  checklist: { step: string; status: "todo" }[] | null;
  /** Whose checklist it is: the session the reply goes to (the plan's author, or the one the person picked). */
  agent: InboxAuthor;
}

/** The plan's steps as checklist lines (the checklist's own length). */
export function planChecklistSteps(titles: readonly string[]): string[] {
  return titles.map((title) => inboxPlanChecklistLine(title, INBOX_STEP_TEXT_MAX));
}

const sameSession = (a: InboxMessage, b: InboxMessage) =>
  a.author.kind === "agent" && b.author.kind === "agent" && !!a.author.session && a.author.session === b.author.session && (a.author.host ?? "") === (b.author.host ?? "");

/**
 * `input.plan` (`{ outcome, message_id? }`) checked against the thread: null without one. The plan is the message
 * `message_id` names in this thread (the reply's own target when absent): the reply answers that message or a later
 * one of the same agent session (a Send's one reply per session answers that session's newest message). Refused
 * (nothing written) when that message holds no plan or is another session's, when a newer version is in the thread,
 * when the plan was already started or sent back (a second Start), and for a Send back that carries nothing.
 */
export function planPlanReply(input: {
  raw: unknown;
  /** The message the reply answers. */
  message: InboxMessage;
  thread: readonly InboxMessage[];
  /** The person's comments the reply carries: the plan's own (on its message or its files) are the ones counted. */
  carried: readonly Pick<InboxAnnotationRecord, "message_id" | "attachment_id" | "message" | "guide">[];
  /** The reply has words or feedback of its own. */
  carriesWords: boolean;
  /** The agent's checklist in this thread now, by session. */
  stepsOf: (session: string) => InboxSteps | null;
  /** The session the reply goes to (`to`, or a handoff's), when the Send named one. */
  to?: InboxAddressee | null;
}): PlannedPlanReply | null {
  const { raw } = input;
  if (raw === undefined || raw === null) return null;
  const outcome = raw && typeof raw === "object" ? (raw as { outcome?: unknown }).outcome : undefined;
  if (typeof outcome !== "string" || !(INBOX_PLAN_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.outcome, { field: "plan" });
  }
  const named = (raw as { message_id?: unknown }).message_id;
  const message = typeof named === "string" && named !== input.message.id ? input.thread.find((m) => m.id === named) : input.message;
  const reaches = !!message && (message.id === input.message.id || sameSession(message, input.message));
  const plan = message && reaches && message.author.kind === "agent" ? parseInboxPlanBlock(message.body) : null;
  if (!message || !plan) throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.no_plan, { field: "plan" });
  const state = inboxPlanStates(input.thread, isInboxNote).get(message.id);
  if (!state || state.state === "started" || state.state === "sent_back") throw new InboxError("plan_settled", INBOX_PLAN_REFUSALS.settled, { field: "plan" });
  if (state.state === "superseded") throw new InboxError("plan_superseded", INBOX_PLAN_REFUSALS.superseded, { field: "plan" });
  const kind = outcome as InboxPlanOutcome;
  // The key decisions the person switched: each one of this plan's, to a choice it turned down (inbox-plan-decisions.ts).
  const changes = inboxPlanDecisionChanges(plan.decisions, (raw as { decisions?: unknown }).decisions);
  if (!changes) throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.decisions, { field: "plan" });
  // The count the card's button showed: comments on the plan's message and its files, never another message's riding along.
  const comments = input.carried.filter((r) => !r.guide && r.message_id === message.id && (!!r.message || r.attachment_id !== "")).length;
  if (kind === "send_back" && comments === 0 && changes.length === 0 && !input.carriesWords) throw new InboxError("validation_error", INBOX_PLAN_REFUSALS.nothing, { field: "plan" });
  const starts = kind !== "send_back";
  const lines = planChecklistSteps(plan.steps.map((s) => s.title));
  // Start sent to another session (the person picked it, the plan's author ended): that session carries the plan out,
  // so the checklist is its own (its step updates are written under its session) and its lead names it the plan.
  const to = input.to?.session;
  const picked = !!to && message.author.kind === "agent" && to !== message.author.session;
  const agent: InboxAuthor = picked ? ([...input.thread].reverse().find((m) => m.author.kind === "agent" && m.author.session === to)?.author ?? { kind: "agent", host: input.to!.host ?? null, session: to, name: null }) : message.author;
  // The agent's own list in this thread with other steps is its own: Start leaves it alone.
  const steps = agent.kind === "agent" && agent.session ? input.stepsOf(inboxStepsAddress(agent)!) : null;
  const had = (steps?.steps ?? []).map((s) => s.step);
  const same = had.length === lines.length && had.every((step, i) => step === lines[i]);
  const checklist = starts && (had.length === 0 || same) ? lines.map((step) => ({ step, status: "todo" as const })) : null;
  const result: Omit<InboxPlanResult, "at"> = {
    message_id: message.id,
    outcome: kind,
    version: state.version,
    comments,
    ...(starts ? { checklist: checklist !== null } : {}),
    ...(changes.length > 0 ? { decisions: changes } : {}),
  };
  const lead = inboxPlanReplyLead({ outcome: kind, message_id: message.id, version: state.version, comments, steps: lines.length, checklist: checklist !== null, picked, changes });
  return { plan: message, result, lead, checklist, agent };
}
