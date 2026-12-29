/**
 * The rolling lines of a Claude Code, Pi or OpenCode session the Inbox did not start (docs/agent-guides/inbox-launch.md,
 * "The rolling lines"): opened by hand in Rex or any terminal, in T3 Code, or given a coordinator's chat later. Each
 * sends its steps as its host says them, read by the feed a launched one of that host has (inbox-run-steps-feed.ts). An Antigravity conversation's come from its hooks in the Claude
 * shape (inbox-antigravity-steps.ts), which also say its turn.
 *
 * Its connection sends its steps only while the Inbox says so on a poll's answer (`steps_wanted`), and the Inbox says so
 * only while a window, here or on a linked machine, shows a thread that is its agent's now. So a session nobody looks at
 * sends nothing, nothing is polled for it, and nothing is stored: its steps are in memory (inbox-run-steps.ts) under the
 * thread's id, where a launched agent's are under its launch's, and go once the session is told to stop.
 *
 * The turn's start comes from the session's own `busy`, so a window opened in the middle of one has its time; the steps
 * before that are not known. Its end comes from its steps, or from the session going idle or away without one.
 *
 * A Codex session has no connection: its turns and steps are read from its own rollout file instead, under the same
 * rule (inbox-codex-rollout.ts), and its turn's start is that file's.
 */
import type { RunStepFeeds } from "./inbox-run-steps-feed";
import type { RunSteps } from "./inbox-run-steps";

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
  feeds: Pick<RunStepFeeds, OutsideFeed | "turnEnd">;
  /** The threads some window shows now, here or on a linked machine. */
  watched(): Iterable<string>;
  /** The Claude Code session that is the thread's agent now and that the Inbox did not start; null: none. */
  agentOf(thread: string): string | null;
  /** Its turn as its connection says; null when it is not live. */
  state(session: string): OutsideState | null;
  /** Whether the turn it is in is this thread's (a session may have several). */
  belongs(session: string, thread: string, turnItem: string | undefined): boolean;
  /** The session works in other open threads too (inbox-shared-session.ts): its steps are no one thread's. */
  quiet(session: string, thread: string): boolean;
  /** The threads a file some window shows came in: their agents' edits show in it, however many threads they work in. */
  fileThreads?(): Iterable<string>;
  /** Everything a session sends, for the files on screen: apart from whose turn it is. */
  onEvents?(session: string, events: readonly unknown[], feed: OutsideFeed): void;
  now(): number;
  /** The windows show other threads (a follower of a session's own record looks again: inbox-codex-rollout.ts). */
  onWatch?(): void;
  /** A shown thread's turn ended well, with its agent's last words (Codex: `task_complete`'s `last_agent_message`). */
  onTurnEnd?(thread: string, session: string, words: string): void;
}

export type OutsideFeed = "claude" | "pi" | "opencode" | "codex";

type Raw = Record<string, unknown> | null | undefined;
const OPENCODE_ENDS = new Set<unknown>(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);
/** Where its turn starts and ends in its events. "resume": a start that continues a turn still open (a Pi retry). */
const EDGES: Record<OutsideFeed, (event: Raw) => "start" | "resume" | "end" | null> = {
  claude: (e) => (e?.kind === "turn_start" ? "start" : e?.kind === "turn_end" ? "end" : null),
  /** inbox-codex-rollout.ts: `{ kind: "turn_start", at }`, `{ kind: "turn_end", words? }`, `{ kind: "codex", method, params }`. */
  codex: (e) => (e?.kind === "turn_start" ? "start" : e?.kind === "turn_end" ? "end" : null),
  pi: (e) => (e?.type === "agent_start" ? "resume" : e?.type === "agent_settled" || (e?.type === "agent_end" && e.willRetry !== true) ? "end" : null),
  opencode: (e) => (e?.type === "session.execution.started" ? "start" : OPENCODE_ENDS.has(e?.type) ? "end" : null),
};

interface Track {
  session: string;
  open: boolean;
  startedAt: number;
  endedAt: number;
  waiting: OutsideState["blocked"] | null;
  /** Its turn is open only while the session waits on the person in its terminal: no steps, no working line. */
  quiet: boolean;
  /** The turn that went quiet when the session began working in another open thread too: open again, from its start, once it no longer does in the same busy run. */
  held: { at: number; busySince: number } | null;
}

export function createOutsideSteps(deps: OutsideStepsDeps) {
  const tracks = new Map<string, Track>();
  /** The sessions told to send their steps, each with the connection that was told (its `started_at`). */
  const told = new Map<string, unknown>();
  const listeners = new Set<(session: string) => void>();

  const threadsOf = (session: string): string[] => [...deps.watched()].filter((thread) => deps.agentOf(thread) === session);
  /** A thread shown that shows its steps: only then is the session asked for them. */
  const wanted = (session: string): boolean => threadsOf(session).some((thread) => !deps.quiet(session, thread)) || [...(deps.fileThreads?.() ?? [])].some((thread) => deps.agentOf(thread) === session);

  const drop = (thread: string, track: Track): void => {
    // Ended before it goes: a window that shows it hears that.
    if (track.open) deps.feeds.turnEnd(thread);
    deps.steps.forget(thread);
    tracks.delete(thread);
  };
  const start = (thread: string, track: Track, at: number): void => {
    deps.steps.turnStart(thread, at, track.session);
    Object.assign(track, { open: true, startedAt: at, waiting: null });
  };
  /** Closed for quiet, not ended: no `endedAt`, so its own busy run can open it again. */
  const close = (thread: string, track: Track): void => {
    deps.feeds.turnEnd(thread);
    track.open = false;
  };
  const end = (thread: string, track: Track): void => {
    close(thread, track);
    Object.assign(track, { endedAt: deps.now(), held: null });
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
    if (!track) tracks.set(thread, (track = { session, open: false, startedAt: 0, endedAt: 0, waiting: null, quiet: false, held: null }));
    const quiet = deps.quiet(session, thread);
    if (track.open && track.quiet !== quiet) {
      if (quiet) track.held = state?.busy === true && state.busySince !== null ? { at: track.startedAt, busySince: state.busySince } : null;
      close(thread, track);
    }
    track.quiet = quiet;
    if (quiet) {
      // A wait on the person is news, not a log: said as today, for as long as it waits.
      if (track.open && !state?.blocked) close(thread, track);
      else if (!track.open && state?.blocked) start(thread, track, deps.now());
    } else if (track.open) {
      // Its steps can say a turn before its `busy` does: only an idle that began after this turn did ends it.
      if (!state || (state.busy === false && state.idleSince !== null && state.idleSince >= track.startedAt)) end(thread, track);
    } else {
      const held = track.held;
      track.held = null;
      if (state?.busy !== true || state.busySince === null) {
        // Not working: nothing opens.
      } else if (held && state.busySince === held.busySince) start(thread, track, held.at);
      else if (state.busySince > track.endedAt && deps.belongs(session, thread, state.turnItem)) start(thread, track, state.busySince);
    }
    const waiting = (track.open && state?.blocked) || null;
    if (waiting !== track.waiting) {
      track.waiting = waiting;
      deps.steps.waiting(thread, waiting);
    }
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
      deps.onWatch?.();
      this.sync();
      const sessions = new Set([...deps.watched(), ...(deps.fileThreads?.() ?? [])].map((thread) => deps.agentOf(thread)));
      for (const session of sessions) if (session && !told.has(session) && wanted(session)) for (const listener of listeners) listener(session);
    },
    /** Every session some shown thread wants steps from now (an Antigravity conversation is told by a file: inbox-antigravity-steps.ts). */
    wantedSessions(): Set<string> {
      const sessions = new Set<string>();
      for (const thread of deps.watched()) {
        const session = deps.agentOf(thread);
        if (session && !deps.quiet(session, thread)) sessions.add(session);
      }
      for (const thread of deps.fileThreads?.() ?? []) {
        const session = deps.agentOf(thread);
        if (session) sessions.add(session);
      }
      return sessions;
    },
    /** Hears each session that is to be told at once. */
    onWanted(listener: (session: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** This connection of the session has not been told yet: its poll is answered at once. */
    due(session: string, connection: unknown): boolean {
      return wanted(session) && (!told.has(session) || told.get(session) !== connection);
    },
    /** A poll of the session is answered now: whether it says `steps_wanted`. Once it does not, its steps go. */
    answer(session: string, connection: unknown): boolean {
      if (wanted(session)) {
        told.set(session, connection);
        return true;
      }
      if (told.delete(session)) for (const [thread, track] of tracks) if (track.session === session && !track.quiet) drop(thread, track);
      return false;
    },
    /** Whether a shown thread wants the session's steps now. */
    wants: (session: string): boolean => wanted(session),
    /** The session's steps, as its connection sends a launched one's, in its host's own words (`feed`). */
    take(session: string, events: unknown, feed: OutsideFeed = "claude"): void {
      const list = Array.isArray(events) ? events : [];
      deps.onEvents?.(session, list, feed);
      for (const thread of threadsOf(session)) if (!tracks.has(thread)) settle(thread);
      for (const [thread, known] of [...tracks]) {
        if (known.session !== session) continue;
        for (const event of list) {
          const edge = EDGES[feed](event as Raw);
          const track = settle(thread);
          if (!track || track.session !== session || track.quiet) break;
          if (edge === "start" || (edge === "resume" && !track.open)) {
            const at = (event as Raw)?.at;
            if (deps.belongs(session, thread, deps.state(session)?.turnItem)) start(thread, track, typeof at === "number" ? at : deps.now());
            else if (track.open) end(thread, track);
          } else if (edge === "end") {
            if (!track.open) continue;
            end(thread, track);
            const words = (event as Raw)?.words;
            if (typeof words === "string" && words) deps.onTurnEnd?.(thread, session, words);
          } else if (edge === null && track.open) {
            if (feed === "claude") deps.feeds.claude(thread, [event]);
            else if (feed === "codex") deps.feeds.codex(thread, String((event as Raw)?.method), (event as Raw)?.params);
            else deps.feeds[feed](thread, event);
          }
        }
      }
    },
  };
}
export type OutsideSteps = ReturnType<typeof createOutsideSteps>;
