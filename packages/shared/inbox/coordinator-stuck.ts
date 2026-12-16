/**
 * When a thread a coordinator holds is stuck (docs/agent-guides/inbox-coordinator.md): its agent should be going on and
 * cannot without someone. The person, 2026-12-15, of a count of eight with none of them stuck: "stuck" has to mean
 * stuck. Only these are:
 *
 * - it failed (its start, its clone, its last turn, or its CLI is gone);
 * - it did not start: it never wrote in the thread, and its session is gone or nothing moved for hours;
 * - words to it wait and it cannot take them, or its session went after it took them and before it answered, with work left;
 * - it hangs: a turn the Inbox can time runs on with nothing coming out of it;
 * - it said so itself (Ship it's "stuck").
 *
 * An agent that had the last word finished its turn: it waits, however long ago that was, and whether or not its session
 * ended or was stopped since (an Inbox restart ends the background ones). So do a closed PR and one whose tests fail.
 *
 * Decided on the coordinator's own computer, from what it reads of each thread, a linked computer's too: the commands, the
 * counts and the notices read it here, and the windows get it on the record (`stuck_threads`).
 */
import { isInboxNote, type InboxMessageWire } from "@plannotator/core/inbox-types";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { CoordinatorThreadIn } from "./coordinator-view";
import { GRID_PLAN_STALE_MS, GRID_STALE_MS, gridStretch, type GridThreadIn } from "./grid";

/** A turn with no open call and nothing coming out of it hangs after this long (the run line already says it is silent). */
export const COORDINATOR_HUNG_SILENT_MS = 30 * 60_000;
/** A turn that may have a command running hangs only after this long with no output, message, step, push or test run. */
export const COORDINATOR_HUNG_MS = GRID_STALE_MS;

const ms = (iso: string | null | undefined): number => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** Words the agent is meant to act on: the person's, or the coordinator's (a tell is stored as a note). */
const toAgent = (m: InboxMessageWire) => m.author.kind === "person" && !m.ack_of && (!isInboxNote(m) || m.coordinator_note?.kind === "tell");
/** The agent's own words: not its permission prompt, nor the Inbox's note of a start, a machine or a failed turn. */
const fromAgent = (m: InboxMessageWire) => m.author.kind === "agent" && !isInboxPermissionSession(m.author.session) && !m.launch_note && !m.machine_note && !m.turn_error;

/** The words to the agent it has not answered: when they were written, and when they reached it. Null: it had the last word. */
function unanswered(t: CoordinatorThreadIn): { at: number; taken: number } | null {
  const sent = t.row?.sent;
  // A thread known only from its row (its computer is away): a coordinator's tell is not seen there.
  if (!t.thread) return sent ? { at: ms(sent.at), taken: ms(sent.checked_at) } : null;
  const last = t.thread.messages.findLast((m) => toAgent(m) || fromAgent(m));
  if (!last || last.author.kind === "agent") return null;
  // The row also knows a read with no delivery of its own (an agent that polls).
  const read = sent && sent.at === last.created_at ? ms(sent.checked_at) : 0;
  return { at: ms(last.created_at), taken: ms(last.delivery?.at) || read };
}

/** Why the thread is stuck (`why` null: nothing more to say than that), or null when it is not. `grid`: the thread as Grid reads it. */
export function coordinatorStuck(t: CoordinatorThreadIn, grid: GridThreadIn, now: number): { why: string | null } | null {
  // On its plan's limit it goes on by itself.
  if (t.row?.plan_limit?.state === "waiting" && !t.run?.stopped_by_person) return null;
  if (t.failed) return { why: "Failed" };
  const owed = unanswered(t);
  const stretch = gridStretch({ created_at: grid.created_at, last_agent_at: grid.last_agent_at, sent: grid.sent, pulls: grid.pulls, steps_at: grid.steps?.at ?? null, nudge: grid.nudge?.last ?? null }, now);
  const moved = Math.max(stretch.moved, owed?.at ?? 0, owed?.taken ?? 0);
  if (!t.stopped && (grid.running || grid.agentState === "working")) {
    // Only a turn in this thread whose start the Inbox knows can be timed: in a terminal of the person's, they may have just begun one.
    const run = t.run;
    if (!t.agentHere || run?.state !== "working" || !run.since) return null;
    if (run.silent && run.silent_since && now - ms(run.silent_since) >= COORDINATOR_HUNG_SILENT_MS) return { why: null };
    return now - Math.max(moved, ms(run.since), ms(run.last_output_at)) >= COORDINATOR_HUNG_MS ? { why: null } : null;
  }
  const said = t.row?.ship_it?.stuck;
  if (said) return { why: said.text };
  // Its turn waits on the person, here or in another thread: that one needs them.
  if (grid.agentState === "waiting") return null;
  const back = t.reconnecting && !t.run?.stopped_by_person;
  const gone = back ? null : t.stopped ? "Stopped" : grid.session_ended || grid.agentState === "ended" ? "agent ended" : null;
  if (!grid.last_agent_at) {
    if (gone) return { why: gone };
    // Not taken yet, it may only be queued: Grid's longer wait for a plan not started.
    return stretch.plan !== null ? (now - stretch.plan >= GRID_PLAN_STALE_MS ? { why: null } : null) : now - moved >= GRID_STALE_MS ? { why: null } : null;
  }
  if (!owed) return null;
  if (!owed.taken) return gone ? { why: gone } : now - owed.at >= GRID_STALE_MS ? { why: null } : null;
  // It took them and rests: it ended its turn with nothing to say. Its session gone instead, it was cut off, unless its
  // checklist was done already (a "thanks" nobody answers).
  const finished = !!grid.steps && grid.steps.total > 0 && grid.steps.done >= grid.steps.total;
  return gone && !finished ? { why: gone } : null;
}
