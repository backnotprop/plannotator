/**
 * The `coordinator` window's list (docs/agent-guides/inbox-coordinator.md): each thread a coordinator holds goes in one
 * group, from what the Inbox already knows of it, read the way Grid reads it (`gridPlace`, its thresholds): Grid's
 * "Needs you" takes priority over a merge. A landed PR counts as merged once any checklist is complete.
 * A thread the coordinator marked done with no merged PR is done, or working while its agent works again.
 * Stuck is only an agent that should be going on and cannot without someone (coordinator-stuck.ts decides it). A PR open for
 * review (not a draft) is in review, however quiet its agent; the rest is working, one that finished its turn and waits too:
 * Grid's "Stale" and "Dropped" do not make a thread stuck.
 *
 * Shipped needs a release fact, which the Inbox does not have for a pull (a PR's state is open, draft, merged or
 * closed; no release or version is kept): `release` is that fact when a caller has one. Today no caller does, so a
 * merged thread reads as merged, never shipped.
 *
 * Pure: the window and the tests call it with the same `GridThreadIn` Grid reads (packages/inbox/grid/gridInput.ts).
 */
import { gridPlace, type GridLine, type GridThreadIn } from "./grid";

export type CoordinatorGroup = "needs_you" | "stuck" | "working" | "in_review" | "merged" | "done";

/** The groups in the order the list draws them. "Done": marked done by the coordinator with no merged PR, its agent not working. */
export const COORDINATOR_GROUPS: readonly CoordinatorGroup[] = ["needs_you", "stuck", "working", "in_review", "merged", "done"];

/**
 * The line's mark: a question waits; only action items wait; stuck; working now (its live ring); open and not working now; a PR open for
 * review; merged; shipped (a release fact); done (the coordinator marked it done, with no merged PR).
 */
export type CoordinatorMark = "question" | "action" | "stuck" | "working" | "idle" | "review" | "merged" | "shipped" | "done" | "archived";

export interface CoordinatorPlace {
  group: CoordinatorGroup;
  mark: CoordinatorMark;
  /** For needs you: what it asks (Grid's words); for stuck: why, when there are words for it. */
  why: string | null;
  /** Its checklist, done of total; null without one. */
  steps: { done: number; total: number } | null;
  /** The PR it is about (`#88`), when it has one. */
  pr: string | null;
  /** When the line last moved, for its order in a group (ms). */
  at: number;
}

export interface CoordinatorGroupIn {
  /** The coordinator marked the thread done. */
  done?: boolean;
  /**
   * The thread its agent took something in last, or is being started for: what it works on now, as far as the Inbox
   * knows. Read for a done thread only, whose agent is often used again for another thread.
   */
  current?: boolean;
  /** The release its merged work went out in, when a caller knows it (none does today). */
  release?: string | null;
  /** Its agent was stopped (by the person, the coordinator or an Inbox restart) and has not started again: never drawn as working now. */
  stopped?: boolean;
  /** The owner still sees a waiting step, with no answer since it was written. */
  stepsWaiting?: boolean;
  /** A question the coordinator can still answer itself, not yet brought to the person. */
  unasked?: boolean;
  /** It is stuck, and why (coordinator-stuck.ts `coordinatorStuck`). */
  stuck?: { why: string | null } | null;
  /** The coordinator's correction that holds now (coordinator-correct.ts `correctionOf`): waiting is not stuck, working is not merged. */
  corrected?: "waiting" | "working" | null;
}

/** No agent on the thread: Grid places nothing, so the line is read as if one were there and its state not known. */
const NO_AGENT: NonNullable<GridThreadIn["agent"]> = { key: "", name: "", host: null };

/** Where Grid puts the thread now, never "not drawn": the person's look is now, so no landed or dropped line is hidden by age. */
function lineOf(t: GridThreadIn, now: number): GridLine {
  const placed = gridPlace({ ...t, agent: t.agent ?? NO_AGENT, seen: { through: now, at: now }, hidden: false }, now);
  // gridPlace answers null only for a thread with no agent (given one above) or one unseen past a week (seen above).
  return placed!.line;
}

export function coordinatorPlaceOf(t: GridThreadIn, now: number, extra: CoordinatorGroupIn = {}): CoordinatorPlace {
  // A coordinator can handle an ordinary question itself. Never hide a person's action item
  // or fold an unanswered question into Done when the last PR merges.
  let line = lineOf(t, now);
  if (line.group === "you" && extra.unasked && !t.actions && !extra.done) {
    const work = lineOf({ ...t, waiting_since: null, open: 0, section: "" }, now);
    if (work.group !== "land") line = work;
  }
  const steps = t.steps && t.steps.total > 0 ? { done: Math.min(t.steps.done, t.steps.total), total: t.steps.total } : null;
  const base = { steps, pr: line.pr, at: line.at };
  if (line.group === "you") return { ...base, group: "needs_you", mark: t.actions > 0 && t.open <= t.actions ? "action" : "question", why: line.ask };
  // Marked done, only a question or an action item (above) is still the person's: a step left waiting is not.
  if (extra.stepsWaiting && !extra.done) return { ...base, group: "needs_you", mark: "question", why: "Waiting on you" };
  // A merged phase isn't the end of a checklist. Keep the PR label, but place the
  // remaining work by the agent's activity, including a stopped or stale worker.
  // So is one the coordinator corrected to working: it looked, and the work goes on.
  const unfinished = !extra.done && line.group === "land" && ((steps && steps.done < steps.total) || extra.corrected === "working");
  if (unfinished) {
    line = lineOf({ ...t, pulls: [] }, now);
    base.at = line.at;
  }
  if (line.group === "land") return { ...base, group: "merged", mark: extra.release ? "shipped" : "merged", why: null };
  // Marked done, then written to again: under Working while its agent works on it, back under Done when it stops (the
  // owner, 2026-12-14). A run line says only that its session is busy, so `current` says it is this thread's work.
  if (extra.done) return extra.current && (t.running || t.agentState === "working") ? { ...base, group: "working", mark: "working", why: null } : { ...base, group: "done", mark: "done", why: null };
  if (extra.stuck && extra.corrected !== "waiting") return { ...base, group: "stuck", mark: "stuck", why: extra.stuck.why };
  // A PR open for review waits on its reviewers, not on its agent: in review however quiet the agent is, or gone.
  if (line.pull?.state === "open") return { ...base, group: "in_review", mark: "review", why: null };
  const working = !extra.stopped && (t.running || (t.agentState === "working" && t.agentHere));
  return { ...base, group: "working", mark: working ? "working" : "idle", why: null };
}

/** Lines in their groups, in the list's order: needs you and stuck longest waiting first; the rest newest first. Empty groups are left out. */
export function coordinatorGroupsOf<T extends { place: CoordinatorPlace }>(lines: readonly T[]): { group: CoordinatorGroup; lines: T[] }[] {
  return COORDINATOR_GROUPS.map((group) => {
    const oldestFirst = group === "needs_you" || group === "stuck";
    const inGroup = lines.filter((l) => l.place.group === group).sort((a, b) => (oldestFirst ? a.place.at - b.place.at : b.place.at - a.place.at));
    return { group, lines: inGroup };
  }).filter((g) => g.lines.length > 0);
}
