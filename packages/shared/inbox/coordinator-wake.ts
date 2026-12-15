/**
 * Waking a coordinator whose own session ended (experimental switch `coordinator`, docs/agent-guides/inbox-coordinator.md),
 * pure. The owner, 2026-12-05: "Try to wake it, otherwise warn the user that it needs to be restarted or something."
 *
 * - Urgent news (`coordinatorWakeUrgent`) wakes it: a held thread now needs the person (a question or an action item),
 *   its agent failed, or it stopped by itself (its session ended, crashed or exited: never the person's own Stop on that
 *   thread, and never the coordinator's own stop, which the watch never reads as news). So does what looks off in the
 *   5-minute check (the owner, 2026-12-14): an agent that finished, reported and is idle, or went silent at work. A due
 *   reminder wakes it too. Everything else (progress, three quiet hours, the person's words in a thread) waits for its
 *   next live moment, as before.
 * - The chat's own run line (`coordinatorChatWake`) says whether a wake may start it: a session that stopped by itself
 *   or failed is started again (the launch engine's respawn, as a person's reply starts it); the person's own Stop is
 *   theirs and is never undone by the Inbox; an agent CLI gone cannot start; one starting or running needs nothing.
 */
import type { InboxLaunchAgent, InboxRun } from "@plannotator/core/inbox-types";

/**
 * Why a coordinator that has urgent news is not running and was not (or could not be) woken. The window's action lives
 * in one place: the run line under its chat for a failed start (its Try again) and an agent that is gone; the line at
 * the top of its chat offers Restart only where the run line offers nothing.
 */
export type CoordinatorNotRunningWhy =
  /** The person stopped it: their choice; the window offers Restart. */
  | "stopped_by_you"
  /** Its start or last turn failed and can be tried again: the run line under its chat offers Try again. */
  | "failed"
  /** Its start failed and cannot be tried again (`no_retry`): nothing to press. */
  | "cannot"
  /** Its agent's CLI is gone: the run line says so; nothing to press. */
  | "missing"
  /** The Inbox could not write the note that starts it, or the note was never taken: the window offers Restart. */
  | "not_woken"
  /** It ended again after each of its last `COORDINATOR_WAKE_CAP` wakes with no word from the person: not woken until they Restart it or write there. */
  | "keeps_ending"
  /**
   * Its agent is one the Inbox did not launch (a session already running, an agent's own thread) and it ended: the
   * Inbox cannot start it, so nothing to press. The same session back (reconnected), the coordinator carries on.
   */
  | "agent_ended";

/** Wakes in a row, each ended again with no word from the person in its chat, after which the Inbox stops waking it. */
export const COORDINATOR_WAKE_CAP = 6;

/**
 * The why for a wake that did not start it: a failure the run line can try again, a failed start with no Try again
 * (`no_retry`), else a note not written or not taken. A failed turn with nothing to send again (`turn_error` with
 * `no_retry`, mostly a turn on the watch's own notes) is the last: its session is live, and Restart writes to it.
 */
export const coordinatorNotWokenWhy = (run: Pick<InboxRun, "state" | "no_retry" | "turn_error"> | null): CoordinatorNotRunningWhy =>
  run?.state === "failed" && run.no_retry ? (run.turn_error ? "not_woken" : "cannot") : run?.state === "failed" || run?.state === "clone_failed" ? "failed" : "not_woken";

/** On `GET /api/inbox/coordinators` only (never stored): the coordinator's session is not running and something needs it. */
export interface CoordinatorNotRunning {
  why: CoordinatorNotRunningWhy;
  /** Held threads with urgent news it has not heard (or whose wake did not take). */
  threads: number;
  /** Its reminders that came due meanwhile. */
  reminders: number;
  /** `failed`: the chat's run line's cause, when it has one. */
  cause: string | null;
  /** The chat's agent, for the words ("Claude Code isn't on this computer any more."). */
  agent: InboxLaunchAgent | null;
}

/** What the watch does for a coordinator whose chat agent is not live (`coordinatorWakeStep`). */
export type CoordinatorWakeStep =
  /** Write its news now: the note starts its session again. */
  | { wake: true }
  /**
   * Nothing now. `not_running`: what the window shows (null: nothing). `forget`: its last wake took, drop it. `later`:
   * the pace holds the wake, which goes by itself once the gap allows (nothing needs the person, so nothing is said).
   */
  | { wake: false; not_running: CoordinatorNotRunning | null; forget: boolean; later?: true };

/**
 * The step for a coordinator whose chat agent is not live, from:
 * - `chat`: `coordinatorChatWake` of its chat's run line; `run`: that line (for its cause and agent);
 * - `urgent`: the held threads with urgent news it was not told; `due`: its reminders due now;
 * - `woke`: the Inbox's last wake of it, and whether that note still waits untaken (`wokePending`);
 * - `gapLeft`: how long until the watch's pace allows another wake (0: now; a minute after its last wake, or 15 once
 *   a wake of its ended session was followed by another end, so a session that keeps ending is woken at most 4 times an hour); `target`: its chat has a session to write to; `waiting`: a `wait` of its is open (proof it lives);
 * - `streak`: its wakes in a row that each ended again with no word from the person (`COORDINATOR_WAKE_CAP` stops them).
 * Never a wake on news it was told: what a wake delivered is `told`, so it is not urgent again.
 */
export function coordinatorWakeStep(input: {
  /** `agent_ended`: its agent is not one the Inbox launched, and it is not live (no note can start it). */
  chat: ReturnType<typeof coordinatorChatWake> | "agent_ended";
  run: Pick<InboxRun, "cause" | "agent" | "state" | "no_retry" | "turn_error"> | null;
  urgent: readonly string[];
  due: number;
  woke: { threads: readonly string[]; reminders: number } | null;
  wokePending: boolean;
  gapLeft: number;
  target: boolean;
  waiting: boolean;
  streak?: number;
}): CoordinatorWakeStep {
  const { chat, run, woke, wokePending } = input;
  // Starting (after a wake), at work, at rest with no line, or inside a `wait`: nothing to do and nothing to say.
  if (input.waiting || chat === "running" || chat === "unknown") return { wake: false, not_running: null, forget: false };
  const pendingWake = woke && wokePending ? woke : null;
  const threads = new Set([...input.urgent, ...(pendingWake?.threads ?? [])]).size;
  const reminders = input.due + (pendingWake?.reminders ?? 0);
  const say = (why: CoordinatorNotRunningWhy): CoordinatorWakeStep => ({
    wake: false,
    not_running: { why, threads, reminders, cause: why === "failed" || why === "cannot" ? (run?.cause ?? null) : null, agent: run?.agent ?? null },
    forget: false,
  });
  const notWoken = coordinatorNotWokenWhy(run);
  if (chat === "stopped_by_you" || chat === "missing" || chat === "cannot" || chat === "agent_ended") {
    if (input.urgent.length === 0 && input.due === 0 && !pendingWake) return { wake: false, not_running: null, forget: !!woke };
    return say(chat);
  }
  if (input.urgent.length === 0 && input.due === 0) {
    // Nothing new. A wake whose note was never taken did not start it: say so. One that took is done with.
    if (pendingWake) return say(notWoken);
    return { wake: false, not_running: null, forget: !!woke };
  }
  if (!input.target) return say(notWoken);
  // Woken that many times in a row and ended each time: the person's to start (a failed start: the run line's Try again).
  if ((input.streak ?? 0) >= COORDINATOR_WAKE_CAP) return say(notWoken === "failed" || notWoken === "cannot" ? notWoken : "keeps_ending");
  // The pace holds it: the wake goes by itself within the gap, so nothing needs the person yet. A wake that was never
  // taken did not start it, though: that is said.
  if (input.gapLeft > 0) return pendingWake ? say(notWoken) : { wake: false, not_running: null, forget: false, later: true };
  return { wake: true };
}

/** A held thread's state (`coordinatorWatchRead`) that wakes an ended coordinator. */
export function coordinatorWakeUrgent(state: string, run: Pick<InboxRun, "stopped_by_person"> | null): boolean {
  if (state === "needs_person" || state === "failed" || state === "finished" || state === "reported" || state === "silent") return true;
  // Stopped by itself: the person's own Stop on that thread is theirs, not news that must wake anyone.
  return state === "stopped" && run?.stopped_by_person !== true;
}

/**
 * What a wake can do with the chat's run line: `wake` (it stopped by itself, or its start failed: a note starts it
 * again), `stopped_by_you` (the person's Stop, or their Cancel of its clone), `missing` (its CLI is gone), `running`
 * (starting or at work: nothing to do), `unknown` (no line: it rests, or the Inbox runs none there; never woken).
 */
export function coordinatorChatWake(run: Pick<InboxRun, "state" | "stopped_by_person" | "no_retry" | "rex" | "turn_error" | "held"> | null): "wake" | "stopped_by_you" | "missing" | "cannot" | "running" | "unknown" {
  if (!run) return "unknown";
  switch (run.state) {
    case "stopped":
      if (run.stopped_by_person) return "stopped_by_you";
      // A process may still run it: the launch engine holds any start until it is gone.
      return run.rex?.held || run.held ? "running" : "wake";
    case "clone_cancelled":
      return "stopped_by_you";
    case "failed":
      // A failed turn's line without Try again still has a live session: the note reaches it as a new turn.
      return run.no_retry && !run.turn_error ? "cannot" : "wake";
    case "clone_failed":
      return "wake";
    case "missing":
      return "missing";
    default:
      return "running";
  }
}
