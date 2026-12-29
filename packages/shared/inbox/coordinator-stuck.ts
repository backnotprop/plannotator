/**
 * When a thread a coordinator holds is stuck (docs/agent-guides/inbox-coordinator.md): its agent should be going on and
 * cannot without someone. The person, 2026-12-15, of a count of eight with none of them stuck: "stuck" has to mean
 * stuck. Only these are:
 *
 * - it failed (its start, its clone, its last turn, or its CLI is gone);
 * - it did not start: no word, step or PR of its own, and its session is gone or nothing moved for hours;
 * - words to it wait and it cannot take them, or the turn it took them in failed and its session went;
 * - it hangs: a turn whose output the Inbox can see runs on with nothing coming out of it;
 * - it said so itself (Ship it's "stuck").
 *
 * An agent that had the last word finished its turn: it waits, however long ago that was, and whether or not its session
 * ended or was stopped since (an Inbox restart ends the background ones). So do a closed PR and one whose tests fail.
 * One that took the last words and said nothing rests too. Its session gone, nothing the Inbox keeps tells a turn cut off
 * from one that ended without words, so it is not called stuck; the watch tells its coordinator once that it stopped.
 *
 * Decided on the coordinator's own computer, from what it reads of each thread, a linked computer's too: the commands, the
 * counts and the notices read it here, and the windows get it on the record (`stuck_threads`).
 */
import { isInboxNote, type InboxMessageWire, isPersonAuthor } from "@plannotator/core/inbox-types";
import { inboxTagsOnly } from "@plannotator/core/inbox-types";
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

/** Words the agent is meant to act on: the person's, or the coordinator's (a tell is stored as a note). Not those for other agents only. */
const toAgent = (m: InboxMessageWire, all: readonly InboxMessageWire[]) =>
  isPersonAuthor(m.author) && !m.ack_of && (!isInboxNote(m) || m.coordinator_note?.kind === "tell") && !inboxTagsOnly(m, m.reply_to ? all.find((one) => one.id === m.reply_to) : undefined);
/** The agent's own words: not its permission prompt, nor the Inbox's note of a start, a machine or a failed turn. */
const fromAgent = (m: InboxMessageWire) => m.author.kind === "agent" && !isInboxPermissionSession(m.author.session) && !m.launch_note && !m.machine_note && !m.turn_error;

/** The newest words between the agent and those it answers to. */
const lastWords = (all: readonly InboxMessageWire[]) => all.findLast((m) => toAgent(m, all) || fromAgent(m));
/** The agent had the last word: its turn is over and it waits. */
export const agentHadLastWord = (all: readonly InboxMessageWire[]): boolean => lastWords(all)?.author.kind === "agent";

/** The words to the agent it has not answered: when they were written, and when they reached it. Null: it had the last word. */
function unanswered(t: CoordinatorThreadIn): { at: number; taken: number; failed?: boolean } | null {
  const sent = t.row?.sent;
  // A thread known only from its row (its computer is away): a coordinator's tell is not seen there.
  if (!t.thread) return sent ? { at: ms(sent.at), taken: ms(sent.checked_at) } : null;
  const { messages } = t.thread;
  const last = lastWords(messages);
  if (!last || last.author.kind === "agent") return null;
  // A read of the thread takes them too, with no delivery of its own (an agent that polls): the row has it for the person's
  // words, the thread's first message for a tell.
  const root = messages[0]!;
  const read = last.seq != null && (root.agent_checked_seq ?? 0) >= last.seq ? ms(root.agent_checked_at) : 0;
  const row = sent && sent.at === last.created_at ? ms(sent.checked_at) : 0;
  return { at: ms(last.created_at), taken: ms(last.delivery?.at) || read || row, failed: messages.slice(messages.indexOf(last) + 1).some((m) => m.turn_error) };
}

/**
 * Why the thread is stuck, as a reading a coordinator's correction can be held to (coordinator-correct.ts): `key` names
 * this one problem (a new one has another key, so the correction ends), and `real` says a correction may not stand over
 * it: a failure, a hung turn, the agent's own "stuck", or words a session that is gone cannot take.
 */
export interface CoordinatorStuckReading {
  why: string | null;
  key: string;
  real: boolean;
}

/** Why the thread is stuck (`why` null: nothing more to say than that), or null when it is not. `grid`: the thread as Grid reads it. */
export function coordinatorStuck(t: CoordinatorThreadIn, grid: GridThreadIn, now: number): { why: string | null } | null {
  const read = coordinatorStuckReading(t, grid, now);
  return read && { why: read.why };
}

export function coordinatorStuckReading(t: CoordinatorThreadIn, grid: GridThreadIn, now: number): CoordinatorStuckReading | null {
  // On its plan's limit it goes on by itself.
  if (t.row?.plan_limit?.state === "waiting" && !t.run?.stopped_by_person) return null;
  if (t.failed) return { why: "Failed", key: "failed", real: true };
  const owed = unanswered(t);
  const stretch = gridStretch({ created_at: grid.created_at, last_agent_at: grid.last_agent_at, sent: grid.sent, pulls: grid.pulls, steps_at: grid.steps?.at ?? null, nudge: grid.nudge?.last ?? null }, now);
  const moved = Math.max(stretch.moved, owed?.at ?? 0, owed?.taken ?? 0);
  if (!t.stopped && (grid.running || grid.agentState === "working")) {
    // Only a turn in this thread whose start the Inbox knows can be timed: in a terminal of the person's, they may have just begun one.
    const run = t.run;
    if (!t.agentHere || run?.state !== "working" || !run.since) return null;
    const hung = { why: null, key: `hung:${run.since}`, real: true };
    if (run.silent && run.silent_since && now - ms(run.silent_since) >= COORDINATOR_HUNG_SILENT_MS) return hung;
    // Absent, its host cannot tell what it writes: a long turn there is only a long turn.
    if (run.last_output_at === undefined) return null;
    return now - Math.max(moved, ms(run.since), ms(run.last_output_at)) >= COORDINATOR_HUNG_MS ? hung : null;
  }
  const said = t.row?.ship_it?.stuck;
  if (said) return { why: said.text, key: `said:${said.at}:${said.text}`, real: true };
  // Its turn waits on the person, here or in another thread: that one needs them.
  if (grid.agentState === "waiting") return null;
  const back = t.reconnecting && !t.run?.stopped_by_person;
  const gone = back ? null : t.stopped ? "Stopped" : grid.session_ended || grid.agentState === "ended" ? "agent ended" : null;
  // The list's time of its last message counts the Inbox's own notes in its name too.
  const wrote = t.thread ? t.thread.messages.some(fromAgent) : !!grid.last_agent_at;
  const worked = (grid.steps?.done ?? 0) > 0 || grid.pulls.length > 0;
  if (!wrote && !worked) {
    if (gone) return { why: gone, key: `start:${gone}`, real: false };
    // Not taken yet, it may only be queued: Grid's longer wait for a plan not started.
    const late = stretch.plan !== null ? now - stretch.plan >= GRID_PLAN_STALE_MS : now - moved >= GRID_STALE_MS;
    return late ? { why: null, key: "start", real: false } : null;
  }
  if (!owed) return null;
  // A step or a PR since, from one that never wrote: it took them.
  const working = wrote ? 0 : Math.max(ms(grid.steps?.at), ...grid.pulls.map((p) => ms(p.added_at)));
  const words = `words:${owed.at}`;
  if (!owed.taken && working <= owed.at) return gone ? { why: gone, key: `${words}:${gone}`, real: true } : now - owed.at >= GRID_STALE_MS ? { why: null, key: words, real: false } : null;
  // It took them and rests, unless that turn failed and its session's end made the run line forget it.
  return gone && owed.failed ? { why: gone, key: `${words}:failed`, real: true } : null;
}
