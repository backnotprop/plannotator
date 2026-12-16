/**
 * A coordinator's correction of how the Inbox reads one thread it holds (`coordinator correct`, docs/agent-guides/inbox-coordinator.md):
 * it looked, and the reading is wrong.
 *
 * - `waiting`: read stuck, but nothing is wrong; it waits for something (a date, a merge, another thread).
 * - `working`: read merged, but its work is not finished.
 *
 * Both stand under Working, where a thread that waits stands today: nothing new on the screen. The correction holds for
 * this thread only, and ends by itself as soon as its agent does something new (a message, a step, a PR) or fails. It
 * never hides what needs the person: a question or an action item places the thread before any correction is read.
 */
import type { GridThreadIn } from "./grid";
import type { InboxCoordinatorThread } from "./coordinator-types";

export const COORDINATOR_CORRECTIONS = ["waiting", "working"] as const;
export type CoordinatorCorrectionAs = (typeof COORDINATOR_CORRECTIONS)[number];
export type CoordinatorCorrection = NonNullable<InboxCoordinatorThread["corrected"]>;

const ms = (iso: string | null | undefined): number => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** The newest thing its agent did that the Inbox keeps: a message in its name, a step, a PR put on the thread. */
export const agentMovedAt = (t: Pick<GridThreadIn, "last_agent_at" | "steps" | "pulls">): number =>
  Math.max(ms(t.last_agent_at), ms(t.steps?.at), ...t.pulls.map((p) => ms(p.added_at)));

/** The correction that holds now, or null: none was made, its agent did something since, or it failed. */
export function correctionOf(entry: Pick<InboxCoordinatorThread, "corrected" | "done_at" | "released_at">, t: Pick<GridThreadIn, "last_agent_at" | "steps" | "pulls">, failed: boolean): CoordinatorCorrection | null {
  const c = entry.corrected;
  if (!c || entry.done_at || entry.released_at || failed) return null;
  return agentMovedAt(t) > ms(c.at) ? null : c;
}

/** How `list` and `show` name a corrected thread's state. */
export const correctedWords = (c: Pick<CoordinatorCorrection, "as" | "why">): string => `${c.as} (corrected by you${c.why ? `: ${c.why}` : ""})`;
