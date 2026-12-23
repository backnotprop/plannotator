/**
 * The digest every space write but create_space returns, in hosted Spaces' form (its agents.md § 5): stage, status,
 * item counts, the items doing and needing the person, open questions, and what others did since this agent's
 * previous write (up to 8 lines). Hosted's `Nudge:` line is not made here (docs/agent-guides/inbox-spaces.md).
 */
import type { Recorded } from "@plannotator/contract/events";
import type { PlanState } from "@plannotator/contract/state";
import { StepStatus } from "@plannotator/contract/steps";
import { outwardEvent } from "./outward";

const SINCE_LINES = 8;

const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
};

function eventLine(recorded: Recorded, state: PlanState): string {
  const name = recorded.by.name;
  const e = recorded.event;
  switch (e.type) {
    case "message.posted":
      return `${name}: ${oneLine(e.text)}`;
    case "question.answered": {
      const q = state.questions[e.questionId];
      const label = q?.choices.find((c) => c.id === e.choiceId)?.label;
      const answer = label && e.text ? `${label}. ${e.text}` : (label ?? e.text ?? "");
      return `${name} answered ${e.questionId}${q ? ` (${oneLine(q.prompt)})` : ""}: ${oneLine(answer)}`;
    }
    case "question.asked":
      return `${name} asked ${e.questionId}: ${oneLine(e.prompt)}`;
    case "plan.started":
      return `${name} started version ${e.version}${e.comments.length ? ` with ${e.comments.length} comment${e.comments.length === 1 ? "" : "s"}` : ""}`;
    case "plan.sent_back":
      return `${name} sent version ${e.version} back with ${e.comments.length} comment${e.comments.length === 1 ? "" : "s"}`;
    case "comment.added":
      return `${name} commented: ${oneLine(e.comment.text)}`;
    case "decision.added":
      return `${name} added decision ${e.decision.id}: ${oneLine(e.decision.title)}`;
    case "version.sent":
      return `${name} sent version ${e.version}`;
    case "step.updated":
      return `${name} marked ${e.stepId} ${e.status}`;
    default:
      return `${name}: ${(outwardEvent(recorded) as { event: { type: string } }).event.type}`;
  }
}

/** The digest after the write at `seq` by the actor `actorId`. */
export function spaceDigest(state: PlanState, events: readonly Recorded[], actorId: string, seq: number): string {
  const lines = [`Stage: ${state.stage}`];
  if (state.status) lines.push(`Status: ${state.status.word} (${state.status.tone}). ${state.status.text}`);
  if (state.steps.length > 0) {
    const counts = StepStatus.options.map((s) => [s, state.steps.filter((step) => step.status === s).length] as const).filter(([, n]) => n > 0);
    lines.push(`Items: ${counts.map(([s, n]) => `${n} ${s}`).join(", ")}`);
  }
  const doing = state.steps.filter((s) => s.status === "doing");
  if (doing.length) lines.push(`Doing: ${doing.map((s) => `${s.id} ${s.title}`).join("; ")}`);
  const needs = state.steps.filter((s) => s.status === "needs_you");
  if (needs.length) lines.push(`Needs you: ${needs.map((s) => `${s.id} ${s.title}`).join("; ")}`);
  const open = Object.values(state.questions).filter((q) => !q.answer);
  if (open.length) lines.push(`Open questions: ${open.map((q) => `${q.id} (${oneLine(q.prompt)})`).join("; ")}`);
  const previous = events.filter((r) => r.seq < seq && r.by.id === actorId).at(-1)?.seq;
  if (previous !== undefined) {
    const others = events.filter((r) => r.seq > previous && r.seq < seq && r.by.id !== actorId);
    if (others.length) {
      lines.push(`Since your last write (seq ${previous}):`);
      for (const r of others.slice(0, SINCE_LINES)) lines.push(`- ${eventLine(r, state)}`);
      if (others.length > SINCE_LINES) lines.push(`- and ${others.length - SINCE_LINES} more: read_space with since ${previous}`);
    }
  }
  return lines.join("\n");
}
