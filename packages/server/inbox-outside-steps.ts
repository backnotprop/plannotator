/**
 * The rolling lines of a Claude Code session the Inbox did not start (docs/agent-guides/inbox-launch.md, "The rolling
 * lines"): opened by hand in Rex or any terminal, in T3 Code, or given a coordinator's chat later.
 *
 * Its connection sends its steps only while the Inbox says so on a poll's answer (`steps_wanted`), and the Inbox says so
 * only while a window, here or on a linked machine, shows a thread that is its agent's now. So a session nobody looks at
 * sends nothing, nothing is polled for it, and nothing is stored: its steps are in memory (inbox-run-steps.ts) under the
 * thread's id, where a launched agent's are under its launch's, and go once the session is told to stop.
 *
 * The turn's start comes from the session's own `busy`, so a window opened in the middle of one has its time; the steps
 * before that are not known. Its end comes from its steps, or from the session going idle or away without one.
 */
import type { RunStepFeeds } from "./inbox-run-steps-feed";
import type { RunSteps } from "./inbox-run-steps";

/** How long a Stop waits for the session's word that its turn ended. */
const STOP_WAIT_MS = 10_000;

export interface OutsideState {
  busy: boolean | null;
  busySince: number | null;
  idleSince: number | null;
  /** The message that started the turn it is in, or the one about to begin; none: the person typed there. */
  turnItem?: string;
  /** What it waits on the person for, in its own terminal. */
  blocked?: "permission" | "question";
}

export interface OutsideStepsDeps {
  steps: RunSteps;
  feeds: Pick<RunStepFeeds, "claude">;
  /** The threads some window shows now, here or on a linked machine. */
  watched(): Iterable<string>;
  /** The Claude Code session that is the thread's agent now and that the Inbox did not start; null: none. */
  agentOf(thread: string): string | null;
  /** Its turn as its connection says; null when it is not live. */
  state(session: string): OutsideState | null;
  /** Whether the turn it is in is this thread's (a session may have several). */
  belongs(session: string, thread: string, turnItem: string | undefined): boolean;
  now(): number;
}

interface Track {
  session: string;
  open: boolean;
  startedAt: number;
  endedAt: number;
  waiting: OutsideState["blocked"] | null;
}

export function createOutsideSteps(deps: OutsideStepsDeps) {
  const tracks = new Map<string, Track>();
  /** The sessions told to send their steps, each with the connection that was told (its `started_at`). */
  const told = new Map<string, unknown>();
  const listeners = new Set<(session: string) => void>();
  /** The sessions whose connection can end a turn, and the Stop each was last told of and has not answered. */
  const stoppable = new Set<string>();
  const stops = new Map<string, { n: number; said: Promise<boolean>; settle(ok: boolean): void }>();
  // From the clock, so a restarted Inbox never says a number the session took before.
  let stopped = Date.now();

  const threadsOf = (session: string): string[] => [...deps.watched()].filter((thread) => deps.agentOf(thread) === session);

  const drop = (thread: string, track: Track): void => {
    // Ended before it goes: a window that shows it hears that.
    if (track.open) deps.steps.turnEnd(thread);
    deps.steps.forget(thread);
    tracks.delete(thread);
  };
  const start = (thread: string, track: Track, at: number): void => {
    deps.steps.turnStart(thread, at);
    Object.assign(track, { open: true, startedAt: at, waiting: null });
  };
  const end = (thread: string, track: Track): void => {
    deps.steps.turnEnd(thread);
    Object.assign(track, { open: false, endedAt: deps.now() });
    // Over, by the Stop or by itself: the order must not reach the next turn.
    stops.get(track.session)?.settle(true);
  };

  const settle = (thread: string): Track | null => {
    const session = deps.agentOf(thread);
    let track = tracks.get(thread);
    if (track && track.session !== session) {
      drop(thread, track);
      track = undefined;
    }
    if (!session) return null;
    const state = deps.state(session);
    if (!track) tracks.set(thread, (track = { session, open: false, startedAt: 0, endedAt: 0, waiting: null }));
    if (track.open) {
      // Its steps can say a turn before its `busy` does: only an idle that began after this turn did ends it.
      if (!state || (state.busy === false && state.idleSince !== null && state.idleSince >= track.startedAt)) end(thread, track);
    } else if (state?.busy === true && state.busySince !== null && state.busySince > track.endedAt && deps.belongs(session, thread, state.turnItem)) {
      start(thread, track, state.busySince);
    }
    const waiting = (track.open && state?.blocked) || null;
    if (waiting !== track.waiting) {
      track.waiting = waiting;
      deps.steps.waiting(thread, waiting);
    }
    if (track.open) deps.steps.stops(thread, stoppable.has(session));
    return track;
  };

  return {
    /** What the windows show, or a session's state, may have moved. Looks only at the threads shown. */
    sync(): void {
      const watched = new Set(deps.watched());
      for (const thread of watched) settle(thread);
      for (const [thread, track] of tracks) if (!watched.has(thread) && !deps.state(track.session)) drop(thread, track);
    },
    /** The windows show other threads: a session not told yet is told now, its held poll answered. */
    watchChanged(): void {
      this.sync();
      const sessions = new Set([...deps.watched()].map((thread) => deps.agentOf(thread)));
      for (const session of sessions) if (session && !told.has(session)) for (const listener of listeners) listener(session);
    },
    /** Hears each session that is to be told at once. */
    onWanted(listener: (session: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** This connection of the session has not been told yet: its poll is answered at once. */
    due(session: string, connection: unknown): boolean {
      return threadsOf(session).length > 0 && (!told.has(session) || told.get(session) !== connection);
    },
    /** A poll of the session is answered now: whether it says `steps_wanted`. Once it does not, its steps go. */
    answer(session: string, connection: unknown): boolean {
      if (threadsOf(session).length > 0) {
        told.set(session, connection);
        return true;
      }
      if (told.delete(session)) for (const [thread, track] of tracks) if (track.session === session) drop(thread, track);
      return false;
    },
    /** A poll of the session said whether its connection can end a turn. */
    polled(session: string, stops: boolean): void {
      if (stoppable.has(session) === stops) return;
      if (stops) stoppable.add(session);
      else stoppable.delete(session);
      this.sync();
    },
    /** Ends the turn the thread's line shows: true once the session says it ended, false when it cannot. */
    stop(thread: string): Promise<boolean> {
      const track = settle(thread);
      if (!track?.open || !stoppable.has(track.session)) return Promise.resolve(false);
      const { session } = track;
      const held = stops.get(session);
      if (held) return held.said;
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const timer = setTimeout(() => settleStop(false), STOP_WAIT_MS);
      const settleStop = (ok: boolean) => {
        clearTimeout(timer);
        stops.delete(session);
        resolve(ok);
      };
      stops.set(session, { n: ++stopped, said: promise, settle: settleStop });
      for (const listener of listeners) listener(session);
      return promise;
    },
    /** The Stop a poll's answer carries, by its number. */
    stopFor(session: string): number | null {
      return stops.get(session)?.n ?? null;
    },
    /** The session answered it. */
    stopAnswered(session: string, n: unknown, ok: boolean): void {
      const stop = stops.get(session);
      if (stop && stop.n === n) stop.settle(ok);
    },
    /** The session's steps, as its connection sends a launched one's. */
    take(session: string, events: unknown): void {
      const list = Array.isArray(events) ? events : [];
      for (const [thread, known] of [...tracks]) {
        if (known.session !== session) continue;
        for (const event of list) {
          const kind = (event as { kind?: unknown } | null)?.kind;
          const track = settle(thread);
          if (!track || track.session !== session) break;
          if (kind === "turn_start") {
            if (deps.belongs(session, thread, deps.state(session)?.turnItem)) start(thread, track, deps.now());
            else if (track.open) end(thread, track);
          } else if (kind === "turn_end") {
            if (track.open) end(thread, track);
          } else if (track.open) deps.feeds.claude(thread, [event]);
        }
      }
    },
  };
}
export type OutsideSteps = ReturnType<typeof createOutsideSteps>;
