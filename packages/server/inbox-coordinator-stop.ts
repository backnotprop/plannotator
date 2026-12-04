/**
 * A coordinator's `stop` and `restart` (`plannotator inbox coordinator stop | restart <thread>`), behind the experimental
 * switch `coordinator` (docs/agent-guides/inbox-coordinator.md), called by inbox-coordinator-run.ts after the commands'
 * route guards. Bun only (the Inbox). No second launcher: both are the person's own paths in the launch engine
 * (inbox-launch.ts `stopThread`, `retryThread`, `threadRun`).
 *
 * - Only a thread this coordinator started and holds live (`thread_not_managed`, `not_started_by_you`): an adopted
 *   thread's agent is the person's, or another agent's.
 * - `stop` is the run line's Stop, read on the line as not the person's ("<agent> stopped. Your reply starts it
 *   again."). The thread stays.
 * - `restart` starts the same session again, never a new one: a stopped one by the coordinator's note, as the person's
 *   reply does (the coordinator's words, or `RESTART_WORDS`); a failed start by Try again.
 * - An agent the person stopped stays stopped: neither `restart` nor `tell` (`personStoppedRefusal`) starts it again;
 *   only the person's own reply does. The person's Stop is kept in the launch engine's memory, so after an Inbox
 *   restart it reads as a plain stop.
 */
import type { InboxRun } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** The launch engine's reach into a thread's launch. `run`: null when the Inbox runs no launch there; `{ run: null }` while its agent is live and idle. */
export interface CoordinatorLaunches {
  run: (threadId: string) => { run: InboxRun | null } | null;
  stop: (threadId: string) => Promise<InboxRun | null>;
  retry: (threadId: string) => Promise<InboxRun | null>;
}

/** What a restart of a stopped agent says to it when the coordinator gives no words. */
export const RESTART_WORDS = "Go on where you left off.";

/** States in which the agent runs, or is on its way to: nothing to start again. */
const RUNNING: ReadonlySet<string> = new Set(["starting", "cloning", "working", "waiting_answer", "waiting_terminal"]);

/** The person pressed Stop on the thread's agent (not the coordinator, not the agent itself). */
export function personStoppedRefusal(launch: { run: InboxRun | null } | null): InboxError | null {
  const run = launch?.run;
  if (run?.state !== "stopped" || !run.stopped_by_person) return null;
  return new InboxError("stopped_by_person", "The person stopped this thread's agent. It stays stopped until they start it again; ask them in your chat if it should go on.");
}

export interface CoordinatorStopDeps {
  launches: CoordinatorLaunches;
  /** The coordinator's live entry for the thread (else `thread_not_managed`). */
  ownLive: (c: InboxCoordinator, threadId: string) => InboxCoordinatorThread;
  /** The thread's name, for its activity line. */
  name: (threadId: string) => string;
  /** The coordinator's note into the thread (as `tell` writes it): a stopped agent starts again on it. */
  note: (c: InboxCoordinator, threadId: string, body: string) => { id: string } | null;
  log: (c: InboxCoordinator, kind: "stopped" | "restarted", threadId: string, text: string) => void;
}

export function createCoordinatorStop(deps: CoordinatorStopDeps) {
  const started = (c: InboxCoordinator, threadId: string) => {
    const entry = deps.ownLive(c, threadId);
    if (entry.how !== "started") throw new InboxError("not_started_by_you", `You did not start ${threadId}, so its agent is not yours to stop or start: tell the person, or release the thread.`);
    const launch = deps.launches.run(threadId);
    if (!launch) throw new InboxError("launch_not_found", `The Inbox runs no agent in ${threadId}.`);
    return launch;
  };

  const stop = async (c: InboxCoordinator, threadId: string) => {
    const { run } = started(c, threadId);
    if (run && !RUNNING.has(run.state)) {
      return { text: `The agent of ${threadId} is not running (${run.state}). Nothing was stopped.`, json: { thread: threadId, stopped: false, run: run.state } };
    }
    const after = await deps.launches.stop(threadId);
    deps.log(c, "stopped", threadId, `Stopped ${deps.name(threadId)}`);
    return { text: `Stopped the agent of ${threadId}. The thread stays; restart starts the same session again.`, json: { thread: threadId, stopped: true, run: after?.state ?? "stopped" } };
  };

  const restart = async (c: InboxCoordinator, threadId: string, words: string | null) => {
    const launch = started(c, threadId);
    const refusal = personStoppedRefusal(launch);
    if (refusal) throw refusal;
    const run = launch.run;
    if (!run || RUNNING.has(run.state)) {
      throw new InboxError("still_running", `The agent of ${threadId} is running${run ? ` (${run.state})` : ""}. To give it new words, use tell.`);
    }
    if (run.state === "stopped") {
      const note = deps.note(c, threadId, words ?? RESTART_WORDS);
      if (!note) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer.`);
      deps.log(c, "restarted", threadId, `Started ${deps.name(threadId)} again`);
      return { text: `Starting the agent of ${threadId} again, in the same thread and session${words ? ", with your words" : ""}.`, json: { thread: threadId, restarted: true, how: "note", message: note.id, words_sent: true } };
    }
    if (run.state === "missing") throw new InboxError("agent_unavailable", `The agent of ${threadId} is not installed on this computer any more. Tell the person.`);
    if (run.state === "failed" && run.untrusted) throw new InboxError("folder_untrusted", `The agent of ${threadId} does not trust its folder. Only the person can trust a folder: ask them to press Trust folder in that thread.`);
    if (run.state === "failed" && !run.no_retry) {
      const after = await deps.launches.retry(threadId);
      deps.log(c, "restarted", threadId, `Started ${deps.name(threadId)} again`);
      const unsent = words ? " Your words were not sent: a failed start is tried again as it was. Tell it once it runs." : "";
      return { text: `Trying the start of ${threadId} again.${unsent}`, json: { thread: threadId, restarted: true, how: "try_again", run: after?.state ?? null, words_sent: false } };
    }
    throw new InboxError("cannot_restart", `The Inbox cannot start the agent of ${threadId} again from here (${run.state}). Tell the person.`);
  };

  return { stop, restart };
}
