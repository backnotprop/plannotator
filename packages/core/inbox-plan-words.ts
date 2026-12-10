/**
 * Plannotator Inbox: every word an agent reads about a plan card (core inbox-plan-block.ts). DRAFTS: the owner
 * approves agent-facing words before they ship; each is listed with Where / Before / After in
 * `.ops/keep/plan-card-20261210/WORDS.md`. `INBOX_PLAN_GUIDE_DRAFT` and `INBOX_PLAN_HELP_DRAFT` are not wired into any
 * tool text or `--help` yet: agents can already send a `:::plan` block (it is read whenever present).
 *
 * Pure: no I/O.
 */

import type { InboxPlanOutcome } from "./inbox-plan-block";

/** "your plan (message msg_…, version 2)". */
const named = (messageId: string, version: number) => `your plan (message ${messageId}, version ${version})`;

const commentsWord = (n: number) => `${n} comment${n === 1 ? "" : "s"}`;

/**
 * The lead line of the person's reply to a plan (the store writes it first, before any comments the reply carries,
 * which follow as comments on a message or a file always do). `picked`: a Start sent to a session other than the
 * plan's author (the person picked it in the recipient list): the plan is named as the plan, not as "your plan".
 */
export function inboxPlanReplyLead(input: { outcome: InboxPlanOutcome; message_id: string; version: number; comments: number; steps: number; checklist: boolean; picked?: boolean }): string {
  const plan = named(input.message_id, input.version);
  const checklist = input.checklist
    ? ` Its ${input.steps === 1 ? "step is" : `${input.steps} steps are`} now this thread's checklist: update ${input.steps === 1 ? "it" : "them"} as you work.`
    : "";
  if (input.picked && input.outcome !== "send_back") {
    const also = input.outcome === "start_anyway" && input.comments > 0 ? `, and take their ${commentsWord(input.comments)} below into account` : "";
    return `The person started the plan in message ${input.message_id} (version ${input.version}) and picked you to carry it out: go ahead${also}.${checklist}`;
  }
  if (input.outcome === "send_back") {
    // With no comment, the person's own words below are what they sent it back with.
    const what = input.comments > 0 ? commentsWord(input.comments) : "a note";
    return `The person sent ${plan} back with ${what}, below. Don't start: change the plan and send a new version as a :::plan block.`;
  }
  if (input.outcome === "start_anyway" && input.comments > 0) {
    return `The person started ${plan}: go ahead, and take their ${commentsWord(input.comments)} below into account.${checklist}`;
  }
  return `The person started ${plan}: go ahead.${checklist}`;
}

/** Refusals the reply route answers (agent- and window-facing). */
export const INBOX_PLAN_REFUSALS = {
  no_plan: "plan: this message holds no :::plan block.",
  settled: "This plan was already started or sent back; nothing was sent.",
  superseded: "A newer version of this plan is in the thread; nothing was sent. Answer the newest one.",
  outcome: 'plan: { outcome: "start", "send_back" or "start_anyway" }.',
  nothing: "Send back carries your comments: comment on the plan or write a reply first.",
  /** The reply route's refusal of a `plan` from anything but the person's window, phone or linked window (person-facing). */
  window: "A plan is started or sent back in the Inbox window.",
} as const;

/** The reply route's words for a `plan` refused because no window, phone or linked window sent it; null for any other body. */
export function inboxPlanWindowRefusal(body: Record<string, unknown>): string | null {
  return body.plan !== undefined ? INBOX_PLAN_REFUSALS.window : null;
}

/**
 * DRAFT, not wired: the one sentence that tells agents the block exists (study § "The agent sentence"). Where it would
 * go: send_message's `body` description and the `plannotator` skill's Inbox section.
 */
export const INBOX_PLAN_GUIDE_DRAFT =
  "For work with several steps that needs the person's go-ahead, keep writing your full plan as a file and attach it, then add the plan's 3–7 short steps on top so the person can read the short version and press Start; for a small task, just do it or ask, with no plan.";

/** DRAFT, not wired: the block's syntax line for `plannotator inbox --help`. */
export const INBOX_PLAN_HELP_DRAFT =
  "A plan to start: a `:::plan` block, its first line the plan in one sentence, then `1. <step>` lines (indented lines under a step are its detail: markdown, a fenced mermaid or html; an indented `Needs you: <what>` line marks what the step needs from the person), an unindented `### <phase>` line between steps to group them, and `Full plan: <attached file name>`; close with `:::`. The person presses Start (its steps become this thread's checklist) or sends it back with comments.";
