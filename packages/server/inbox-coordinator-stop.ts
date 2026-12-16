/**
 * A coordinator's `stop` and `restart` (`plannotator inbox coordinator stop | restart <thread>`), behind the experimental
 * switch `coordinator` (docs/agent-guides/inbox-coordinator.md), called by inbox-coordinator-run.ts after the commands'
 * route guards. Bun only (the Inbox). No second launcher: both are the person's own paths in the launch engine
 * (inbox-launch.ts `stopThread`, `retryThread`, `rootRun`), on this computer only: that engine owns the process.
 *
 * - Only a thread this coordinator started and holds live (`thread_not_managed`, `not_started_by_you`): an adopted
 *   thread's agent is the person's, or another agent's. Only the thread root's own launch, the one the coordinator
 *   started, and its own session: never a session the person started later in the thread with a reply. Once they did
 *   (it is the thread's newest launch), the thread is theirs: both refused (`person_took_over`).
 * - `stop` is the run line's Stop, read on the line as not the person's ("<agent> stopped. Your reply starts it
 *   again."). One whose last turn ended in an error is stopped too: its session is still open. The thread stays. The launch record keeps it over an Inbox restart, as not the person's, so a reply that
 *   was waiting at the stop does not start the agent again by itself.
 * - `restart` starts the same session again, never a new one: a stopped one by the coordinator's note to that session,
 *   as the person's reply does (the coordinator's words, or `RESTART_WORDS`; a tell, counted as one); a failed start, a
 *   clone that failed or was stopped, or a turn that ended in an error, by Try again, as it was (the words are not sent).
 *   A failed turn whose line offers no Try again (`no_retry`: nothing to send again) is refused as `not_stopped`: its
 *   session is live, and tell gives it words.
 * - An agent the person stopped stays stopped: neither `restart` nor `tell` (`personStoppedRefusal`) starts it again;
 *   only the person's own reply does. The launch record keeps the person's Stop over an Inbox restart.
 */
import type { InboxRun } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorRunFailed } from "@plannotator/shared/inbox/coordinator-watch";
import { InboxError } from "@plannotator/shared/inbox/schema";

/**
 * The launch engine's reach into a thread's launch. `run`: the thread's newest launch, or with `session` the newest of
 * that session's there (what a tell to it reaches); `root`:
 * the thread root's own launch (what stop and restart act on), `taken_over` when a later launch in the thread (a
 * session the person started there with a reply) is its newest, and `to` its own session. Each null when the Inbox runs
 * no launch there; `run: null` while its agent is live and idle (or its line has nothing to say).
 */
export interface CoordinatorLaunches {
  run: (threadId: string, session?: string) => { run: InboxRun | null } | null;
  root: (threadId: string) => { run: InboxRun | null; taken_over: boolean; to: { host: string; session: string } | null } | null;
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

/**
 * The thread's agent is stopped now: its newest launch, whoever started it and whoever stopped it. What the
 * coordinator's list (`stopped_threads`) and `agent` read, so a stopped agent never reads as working. Only stop and
 * restart read the root's own launch, and refuse a thread the person took over (`person_took_over`).
 */
export function agentStopped(newest: ReturnType<CoordinatorLaunches["run"]>): boolean {
  return newest?.run?.state === "stopped";
}

/** The thread's agent failed now (its start, its clone, its last turn, or its CLI is gone): the list's `failed_threads`. */
export function agentFailed(newest: ReturnType<CoordinatorLaunches["run"]>): boolean {
  return coordinatorRunFailed(newest?.run);
}

export interface CoordinatorStopDeps {
  launches: CoordinatorLaunches;
  /** The coordinator's live entry for the thread (else `thread_not_managed`). */
  ownLive: (c: InboxCoordinator, threadId: string) => InboxCoordinatorThread;
  /** The thread's name, for its activity line. */
  name: (threadId: string) => string;
  /** The agent the thread belongs to now, and its name there (inbox-thread-agent.ts). */
  agent: (threadId: string) => { session: string; name: string } | null;
  /** The person gave the thread to another agent since it started. */
  handedOn: (threadId: string) => boolean;
  /**
   * The coordinator's note into the thread (as `tell` writes it, and counted as one), to `to`, the root launch's own
   * session: a stopped agent starts again on it.
   */
  note: (c: InboxCoordinator, threadId: string, body: string, to: { host: string; session: string } | null) => { id: string } | null;
  log: (c: InboxCoordinator, kind: "stopped" | "restarted", threadId: string, text: string) => void;
}

export function createCoordinatorStop(deps: CoordinatorStopDeps) {
  const started = (c: InboxCoordinator, threadId: string) => {
    const entry = deps.ownLive(c, threadId);
    if (entry.how !== "started") throw new InboxError("not_started_by_you", `You did not start ${threadId}, so its agent is not yours to stop or start: tell the person, or release the thread.`);
    const launch = deps.launches.root(threadId);
    if (!launch) throw new InboxError("launch_not_found", `The Inbox on this computer runs no agent you started in ${threadId}.`);
    // The person replied there to a session of their own: the thread's agent is theirs now, not the one you started.
    if (launch.taken_over) throw new InboxError("person_took_over", `The person took ${threadId} over with a session of their own, so its agent is theirs now: ask them in your chat if it should change.`);
    // Given to an agent already running, which no launch shows: the one you started is not the thread's agent any more.
    const now = launch.to ? deps.agent(threadId) : null;
    if (now && now.session !== launch.to!.session && deps.handedOn(threadId)) throw new InboxError("person_took_over", `The person gave ${threadId} to ${now.name}, which you did not start: tell it, or ask the person in your chat.`);
    return launch;
  };

  const stop = async (c: InboxCoordinator, threadId: string) => {
    const { run, to } = started(c, threadId);
    // A last turn that failed leaves its session open: stopping it ends that process, so a restart goes on in a new one.
    const failedTurn = run?.state === "failed" && run.turn_error === true && !!to;
    if (run && !RUNNING.has(run.state) && !failedTurn) {
      return { text: `The agent of ${threadId} is not running (${run.state}). Nothing was stopped.`, json: { thread: threadId, stopped: false, run: run.state } };
    }
    const after = await deps.launches.stop(threadId);
    deps.log(c, "stopped", threadId, `Stopped ${deps.name(threadId)}`);
    const state = after?.state ?? "stopped";
    const again = state === "clone_cancelled" ? "restart clones it again, then starts it" : "restart starts the same session again";
    return { text: `Stopped the agent of ${threadId}. The thread stays; ${again}.`, json: { thread: threadId, stopped: true, run: state } };
  };

  /** Try again, as the run line's button does: the line it leaves, and what was tried. */
  const tryAgain = async (c: InboxCoordinator, threadId: string, words: string | null, how: "try_again" | "clone_again" | "send_again", said: string) => {
    const after = await deps.launches.retry(threadId);
    deps.log(c, "restarted", threadId, `Started ${deps.name(threadId)} again`);
    const unsent = words ? " Your words were not sent: tell it once it runs." : "";
    return { text: `${said}${unsent}`, json: { thread: threadId, restarted: true, how, run: after?.state ?? null, words_sent: false } };
  };

  const restart = async (c: InboxCoordinator, threadId: string, words: string | null) => {
    const launch = started(c, threadId);
    // The person's Stop. Not taken over (`started`), the root's own launch is the thread's newest: one read is both.
    const refusal = personStoppedRefusal(launch);
    if (refusal) throw refusal;
    const run = launch.run;
    if (!run) throw new InboxError("not_stopped", `The agent of ${threadId} is not stopped, so there is nothing to restart. \`agent ${threadId}\` says what it is doing; a tell gives it words.`);
    if (RUNNING.has(run.state)) throw new InboxError("still_running", `The agent of ${threadId} is running (${run.state}). To give it new words, use tell.`);
    if (run.state === "stopped" && launch.to) {
      // To the root's own session, never whoever wrote last there.
      const note = deps.note(c, threadId, words ?? RESTART_WORDS, launch.to);
      if (!note) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer.`);
      deps.log(c, "restarted", threadId, `Started ${deps.name(threadId)} again`);
      return { text: `Starting ${deps.agent(threadId)?.name ?? "the agent"} in ${threadId} again, in the same thread and session${words ? ", with your words" : ""}.`, json: { thread: threadId, restarted: true, how: "note", message: note.id, words_sent: true } };
    }
    if (run.state === "clone_failed" || run.state === "clone_cancelled") return tryAgain(c, threadId, words, "clone_again", `Cloning the repo of ${threadId} again; its agent starts once it is cloned.`);
    if (run.state === "missing") throw new InboxError("agent_unavailable", `The agent of ${threadId} is not installed on this computer any more. Tell the person.`);
    if (run.state === "failed" && run.untrusted) throw new InboxError("folder_untrusted", `The agent of ${threadId} does not trust its folder. Only the person can trust a folder: ask them to press Trust folder in that thread.`);
    // A failed turn whose line offers no Try again: its session is live, so words go in with tell.
    if (run.state === "failed" && run.turn_error && run.no_retry) throw new InboxError("not_stopped", `The last turn of ${threadId} failed and there is nothing to send again; its session is live. Use tell to give it words.`);
    if (run.state === "failed" && run.turn_error) return tryAgain(c, threadId, words, "send_again", `The last turn of ${threadId} ended in an error: the message it was answering goes to the same session once more.`);
    if (run.state === "failed" && !run.no_retry) return tryAgain(c, threadId, words, "try_again", `Trying the start of ${threadId} again, as it was.`);
    throw new InboxError("cannot_restart", `The Inbox cannot start the agent of ${threadId} again from here (${run.state}). Tell the person.`);
  };

  return { stop, restart };
}
