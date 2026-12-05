/**
 * Waking a coordinator whose own session ended (experimental switch `coordinator`, docs/agent-guides/inbox-coordinator.md),
 * pure. The owner, 2026-12-05: "Try to wake it, otherwise warn the user that it needs to be restarted or something."
 *
 * - Urgent news (`coordinatorWakeUrgent`) wakes it: a held thread now needs the person (a question or an action item),
 *   its agent failed, or it stopped by itself (its session ended, crashed or exited: never the person's own Stop on that
 *   thread, and never the coordinator's own stop, which the watch never reads as news). A due reminder wakes it too.
 *   Everything else (progress, a finish, three quiet hours, the person's words in a thread) waits for its next live
 *   moment, as before.
 * - The chat's own run line (`coordinatorChatWake`) says whether a wake may start it: a session that stopped by itself
 *   or failed is started again (the launch engine's respawn, as a person's reply starts it); the person's own Stop is
 *   theirs and is never undone by the Inbox; an agent CLI gone cannot start; one starting or running needs nothing.
 */
import type { InboxLaunchAgent, InboxRun } from "@plannotator/core/inbox-types";

/** Why a coordinator that has urgent news is not running and was not (or could not be) woken. */
export type CoordinatorNotRunningWhy = "stopped_by_you" | "failed" | "missing" | "limit";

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
  /** Nothing now. `not_running`: what the window shows (null: nothing). `forget`: its last wake took, drop it. */
  | { wake: false; not_running: CoordinatorNotRunning | null; forget: boolean };

/**
 * The step for a coordinator whose chat agent is not live, from:
 * - `chat`: `coordinatorChatWake` of its chat's run line; `run`: that line (for its cause and agent);
 * - `urgent`: the held threads with urgent news it was not told; `due`: its reminders due now;
 * - `woke`: the Inbox's last wake of it, and whether that note still waits untaken (`wokePending`);
 * - `gapLeft`: how long until the watch's pace allows another wake (0: now; the watch's own 15-minute gap, so at most
 *   4 an hour); `target`: its chat has a session to write to; `waiting`: a `wait` of its is open (proof it lives).
 * Never a wake on news it was told: what a wake delivered is `told`, so it is not urgent again.
 */
export function coordinatorWakeStep(input: {
  chat: ReturnType<typeof coordinatorChatWake>;
  run: Pick<InboxRun, "cause" | "agent"> | null;
  urgent: readonly string[];
  due: number;
  woke: { threads: readonly string[]; reminders: number } | null;
  wokePending: boolean;
  gapLeft: number;
  target: boolean;
  waiting: boolean;
}): CoordinatorWakeStep {
  const { chat, run, woke, wokePending } = input;
  // Starting (after a wake), at work, at rest with no line, or inside a `wait`: nothing to do and nothing to say.
  if (input.waiting || chat === "running" || chat === "unknown") return { wake: false, not_running: null, forget: false };
  const pendingWake = woke && wokePending ? woke : null;
  const threads = new Set([...input.urgent, ...(pendingWake?.threads ?? [])]).size;
  const reminders = input.due + (pendingWake?.reminders ?? 0);
  const say = (why: CoordinatorNotRunningWhy): CoordinatorWakeStep => ({
    wake: false,
    not_running: { why, threads, reminders, cause: why === "failed" ? (run?.cause ?? null) : null, agent: run?.agent ?? null },
    forget: false,
  });
  if (input.urgent.length === 0 && input.due === 0) {
    // Nothing new. A wake whose note was never taken did not start it: say so. One that took is done with.
    if (pendingWake) return say(chat === "stopped_by_you" ? "stopped_by_you" : chat === "missing" ? "missing" : "failed");
    return { wake: false, not_running: null, forget: !!woke };
  }
  if (chat === "stopped_by_you") return say("stopped_by_you");
  if (chat === "missing") return say("missing");
  if (chat === "cannot" || !input.target) return say("failed");
  if (input.gapLeft > 0) return say("limit");
  return { wake: true };
}

/** A held thread's state (`coordinatorWatchRead`) that wakes an ended coordinator. */
export function coordinatorWakeUrgent(state: string, run: Pick<InboxRun, "stopped_by_person"> | null): boolean {
  if (state === "needs_person" || state === "failed") return true;
  // Stopped by itself: the person's own Stop on that thread is theirs, not news that must wake anyone.
  return state === "stopped" && run?.stopped_by_person !== true;
}

/**
 * What a wake can do with the chat's run line: `wake` (it stopped by itself, or its start failed: a note starts it
 * again), `stopped_by_you` (the person's Stop, or their Cancel of its clone), `missing` (its CLI is gone), `running`
 * (starting or at work: nothing to do), `unknown` (no line: it rests, or the Inbox runs none there; never woken).
 */
export function coordinatorChatWake(run: Pick<InboxRun, "state" | "stopped_by_person" | "no_retry" | "rex"> | null): "wake" | "stopped_by_you" | "missing" | "cannot" | "running" | "unknown" {
  if (!run) return "unknown";
  switch (run.state) {
    case "stopped":
      if (run.stopped_by_person) return "stopped_by_you";
      // In Rex, a process may still run it: the launch engine holds any start until it is gone.
      return run.rex?.held ? "running" : "wake";
    case "clone_cancelled":
      return "stopped_by_you";
    case "failed":
      return run.no_retry ? "cannot" : "wake";
    case "clone_failed":
      return "wake";
    case "missing":
      return "missing";
    default:
      return "running";
  }
}
