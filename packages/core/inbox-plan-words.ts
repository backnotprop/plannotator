/**
 * Plannotator Inbox: the words an agent reads about a plan card (core inbox-plan-block.ts): the reply's lead line, the
 * refusals, and the block's `--help` syntax. The sentence that says when to send a plan is `INBOX_PLAN_GUIDE` in the
 * connection contract (packages/shared/inbox/connection.ts), which every copy of send_message's body reads, the Claude
 * Code mod's byte copy included (it can import only its own folder).
 *
 * Pure: no I/O.
 */

import type { InboxPlanOutcome } from "./inbox-plan-block";
import { inboxPlanChangesLine, type InboxPlanDecisionChange } from "./inbox-plan-decisions";

/** "your plan (message msg_…, version 2)". */
const named = (messageId: string, version: number) => `your plan (message ${messageId}, version ${version})`;

const commentsWord = (n: number) => `${n} comment${n === 1 ? "" : "s"}`;

/**
 * The lead line of the person's reply to a plan (the store writes it first, before any comments the reply carries,
 * which follow as comments on a message or a file always do). `picked`: a Start sent to a session other than the
 * plan's author (the person picked it in the recipient list): the plan is named as the plan, not as "your plan".
 * A Start or Start anyway opens "The person approved …" and says "start now" (words approved by the owner, 2026-12-10:
 * "Tell the agent it should start"); Send back is as before.
 */
export function inboxPlanReplyLead(input: { outcome: InboxPlanOutcome; message_id: string; version: number; comments: number; steps: number; checklist: boolean; picked?: boolean; changes?: readonly Pick<InboxPlanDecisionChange, "title" | "to">[] }): string {
  const plan = named(input.message_id, input.version);
  const changes = input.changes ?? [];
  const one = changes.length === 1;
  // With switched decisions the checklist (the plan's steps as written) is the agent's to rewrite where they apply (the owner, 2026-12-10).
  const rewrite = changes.length === 0 ? "" : input.steps === 1 ? `rewrite it if the ${one ? "change affects" : "changes affect"} it, and ` : `rewrite the ones the ${one ? "change affects" : "changes affect"}, and `;
  const checklist = input.checklist
    ? ` Its ${input.steps === 1 ? "step is" : `${input.steps} steps are`} now this thread's checklist: ${rewrite}update ${input.steps === 1 ? "it" : "them"} as you work.`
    : "";
  if (changes.length > 0) {
    // The person switched key decisions: said first, plainly, with what to do about the steps that hang on them.
    const withChanges = `with ${changes.length} change${one ? "" : "s"}: ${inboxPlanChangesLine(changes)}`;
    if (input.outcome === "send_back") {
      const also = input.comments > 0 ? `, and ${commentsWord(input.comments)}, below` : "";
      return `The person sent ${plan} back ${withChanges}${also}. Don't start: change the plan and send a new version as a :::plan block.`;
    }
    const also = input.outcome === "start_anyway" && input.comments > 0 ? `, re-plan the steps that depend on ${one ? "it" : "them"}, and take their ${commentsWord(input.comments)} below into account` : `, and re-plan the steps that depend on ${one ? "it" : "them"}`;
    const go = `Start now with ${one ? "that change" : "those changes"}${also}.`;
    if (input.picked) return `The person approved the plan in message ${input.message_id} (version ${input.version}) ${withChanges}, and picked you to carry it out. ${go}${checklist}`;
    return `The person approved ${plan} ${withChanges}. ${go}${checklist}`;
  }
  if (input.picked && input.outcome !== "send_back") {
    const also = input.outcome === "start_anyway" && input.comments > 0 ? `, and take their ${commentsWord(input.comments)} below into account` : "";
    return `The person approved the plan in message ${input.message_id} (version ${input.version}) and picked you to carry it out: start now${also}.${checklist}`;
  }
  if (input.outcome === "send_back") {
    // With no comment, the person's own words below are what they sent it back with.
    const what = input.comments > 0 ? commentsWord(input.comments) : "a note";
    return `The person sent ${plan} back with ${what}, below. Don't start: change the plan and send a new version as a :::plan block.`;
  }
  if (input.outcome === "start_anyway" && input.comments > 0) {
    return `The person approved ${plan}: start now, and take their ${commentsWord(input.comments)} below into account.${checklist}`;
  }
  return `The person approved ${plan}: start now.${checklist}`;
}

/** Refusals the reply route answers (agent- and window-facing). */
export const INBOX_PLAN_REFUSALS = {
  no_plan: "plan: this message holds no :::plan block.",
  settled: "This plan was already started or sent back; nothing was sent.",
  superseded: "A newer version of this plan is in the thread; nothing was sent. Answer the newest one.",
  outcome: 'plan: { outcome: "start", "send_back" or "start_anyway" }.',
  nothing: "Send back carries your comments: comment on the plan or write a reply first.",
  decisions: "plan.decisions: each change names one of this plan's key decisions once (`key`) and one of the choices it turned down (`to`); nothing was sent.",
  /** The reply route's refusal of a `plan` from anything but the person's window, phone or linked window (person-facing). */
  window: "A plan is started or sent back in the Inbox window.",
} as const;

/** The reply route's words for a `plan` refused because no window, phone or linked window sent it; null for any other body. */
export function inboxPlanWindowRefusal(body: Record<string, unknown>): string | null {
  return body.plan !== undefined ? INBOX_PLAN_REFUSALS.window : null;
}

/**
 * The block's syntax, in `plannotator inbox --help` (its block syntaxes) and alone as `plannotator inbox --help plan`
 * (apps/hook/server/inbox-help-before-after.ts). Words approved by the owner, 2026-12-10.
 */
export const INBOX_PLAN_HELP =
  "A plan to start: a `:::plan` block, its first line the plan in one sentence, then optional `Goal: <what done looks like>` and `Not doing: <what you leave out>` lines and `Decision: <topic>` blocks, a recap of the key decisions you already made for this plan (indented under it: `- [x] <what you decided> — <a short note>`, `- [ ] <a choice you turned down> — <its trade-off>`, `Why: <reason>`, `Cost: <what it costs>`; only the critical ones, never open questions, at most 7; most small plans have none), then `1. <step>` lines, each title under 80 characters as it becomes a checklist line (indented lines under a step are its detail: markdown, a fenced mermaid or html; an indented `Needs you: <what>` line marks what the step needs from the person), an unindented `### <phase>` line between steps to group them, and `Full plan: <attached file name>`; close with `:::`. The person presses Start (its steps become this thread's checklist), may switch a decision to a choice you turned down, or sends it back with comments.";
