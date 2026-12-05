/**
 * The Inbox's watch over the threads each coordinator holds (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md). Bun only (the Inbox). Keeping watch costs no tokens: the Inbox reads what
 * it already keeps (packages/shared/inbox/coordinator-watch.ts) and wakes the coordinator only when one of its threads
 * now waits on the person, failed, finished, or has not moved for three hours. The coordinator never polls.
 *
 * - When it looks: `COORDINATOR_WATCH_SETTLE_MS` after the store changes (so changes that come together are told
 *   together), and every `COORDINATOR_WATCH_MS` for what changes with time alone (three quiet hours, a turn that ended
 *   with nothing written). The timer runs only while a coordinator that has not ended holds a thread live, and a look
 *   does nothing while the switch is off. No agent is involved in a look.
 * - How it wakes: one Inbox note in the coordinator's chat (store `tellAsCoordinator`, `coordinator_note.kind: "watch"`),
 *   addressed to the chat's agent now (`threadOwner`), naming every thread that changed: the existing wake path, so
 *   every agent kind's own wake carries it. At most one note a minute per coordinator (`COORDINATOR_WATCH_GAP_MS`);
 *   what comes sooner waits for the next note.
 * - Told once: each thread's `told` (state and key) is written to the record after its note, so the same state is never
 *   told twice, and an Inbox restart neither tells it again nor loses one not yet told (its `told` was not written).
 *   A thread it adopted is first read silently (nothing it was not told when it took it on); one it started is told
 *   of its first news.
 * - Never while the person has stopped the coordinator's own agent (its chat's run line says stopped): its news waits
 *   until they start it again. Never for a thread it let go of or marked done, nor once it has ended.
 *
 * The recap (`recap`): added under the person's words to each message they write in a coordinator's chat, the threads
 * it coordinates now, counted, and the ones that moved since its last message there (coordinator-watch-words.ts).
 */
import type { InboxRun } from "@plannotator/core/inbox-types";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorOfChat, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import type { CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { coordinatorMovedAt, coordinatorRecapState, coordinatorWatchNews, coordinatorWatchRead, coordinatorWatchThread } from "@plannotator/shared/inbox/coordinator-watch";
import { coordinatorRecap, coordinatorWatchLine, coordinatorWatchNote } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { InboxCoordinatorStore } from "./inbox-coordinators";
import { coordinatorStartsOf } from "./inbox-coordinator-run";

export const COORDINATOR_WATCH_MS = 2 * 60_000;
export const COORDINATOR_WATCH_SETTLE_MS = 15_000;
export const COORDINATOR_WATCH_GAP_MS = 60_000;

export interface CoordinatorWatchDeps {
  /** The experimental switch, read on every look. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** The threads a coordinator holds live, read as its commands read them (one list read per call). */
  threads: (c: InboxCoordinator) => CoordinatorThreadIn[];
  /** A thread's newest launch's run line (`launch.threadRun`): null when the Inbox runs none there, or it is live and idle. */
  run: (threadId: string) => InboxRun | null;
  /** The session that owns a thread now (`store.threadOwner`). */
  owner: (threadId: string) => { host: string | null; session: string } | null;
  /** When the chat's agent last wrote in the chat, or null. */
  lastSaid: (c: InboxCoordinator) => string | null;
  /** Writes the note in the chat to its agent; false when it could not. */
  note: (c: InboxCoordinator, to: { host: string; session: string }, body: string) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface CoordinatorWatch {
  /** Something changed in the store or a run line: look again soon. */
  changed(): void;
  /** Look now; answers how many notes it wrote. */
  check(): number;
  /** The recap for a message the person wrote in this chat, or null when it is not a live coordinator's chat (or the switch is off). */
  recap(chatThreadId: string): string | null;
  close(): void;
}

export function createCoordinatorWatch(deps: CoordinatorWatchDeps): CoordinatorWatch {
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const lastNote = new Map<string, number>();
  let soon: unknown = null;
  let tick: unknown = null;
  let closed = false;

  const watched = () => deps.coordinators.list().filter((c) => isLiveCoordinator(c) && c.managed.some(isLiveEntry));
  let active = watched().length > 0;

  const lookIn = (ms: number) => {
    if (closed || soon !== null) return;
    soon = setTimer(() => {
      soon = null;
      check();
    }, ms);
  };
  /** The timer runs only while something is watched. */
  const arm = () => {
    if (closed) return;
    if (active && tick === null) {
      tick = setTimer(() => {
        tick = null;
        check();
        arm();
      }, COORDINATOR_WATCH_MS);
    } else if (!active && tick !== null) {
      clearTimer(tick);
      tick = null;
    }
  };

  function check(): number {
    if (closed || !deps.on()) return 0;
    const t = now();
    let written = 0;
    for (const c of watched()) {
      // The person stopped the coordinator's own agent: a note would start it again. Its news waits.
      if (deps.run(c.thread_id)?.state === "stopped") continue;
      const seed: { thread_id: string; state: string; key: string }[] = [];
      const news: { thread_id: string; state: string; key: string; line: string }[] = [];
      for (const thread of deps.threads(c)) {
        const read = coordinatorWatchRead(thread, deps.run(thread.entry.thread_id), t);
        const told = { thread_id: thread.entry.thread_id, state: read.state, key: read.key };
        if (!thread.entry.told && thread.entry.how === "adopted") seed.push(told);
        else if (read.change && coordinatorWatchNews(read, thread.entry.told ?? null)) news.push({ ...told, line: coordinatorWatchLine(coordinatorWatchThread(thread, t), read.change) });
      }
      if (seed.length) deps.coordinators.setTold(c.id, seed, new Date(t));
      if (news.length === 0) continue;
      const to = deps.owner(c.thread_id);
      // No agent on the chat yet: kept for the next look.
      if (!to?.host) continue;
      const last = lastNote.get(c.id);
      if (last !== undefined && t - last < COORDINATOR_WATCH_GAP_MS) {
        lookIn(COORDINATOR_WATCH_GAP_MS - (t - last));
        continue;
      }
      if (!deps.note(c, { host: to.host, session: to.session }, coordinatorWatchNote(news.map((n) => n.line)))) continue;
      lastNote.set(c.id, t);
      deps.coordinators.setTold(c.id, news.map(({ line: _line, ...told }) => told), new Date(t));
      written += 1;
    }
    return written;
  }

  const unsubscribe = deps.coordinators.subscribe(() => {
    active = watched().length > 0;
    arm();
  });
  arm();
  // A look soon after the Inbox starts: news that came while it was down, or was not yet told, is told then.
  if (active) lookIn(COORDINATOR_WATCH_SETTLE_MS);

  return {
    changed() {
      if (active) lookIn(COORDINATOR_WATCH_SETTLE_MS);
    },
    check,
    recap(chatThreadId) {
      if (!deps.on()) return null;
      const c = coordinatorOfChat(deps.coordinators.list(), chatThreadId);
      if (!c) return null;
      const t = now();
      const said = Date.parse(deps.lastSaid(c) ?? "");
      return coordinatorRecap({
        threads: deps.threads(c).map((thread) => ({ thread: coordinatorWatchThread(thread, t), state: coordinatorRecapState(thread, t), moved_at: coordinatorMovedAt(thread) })),
        started: coordinatorStartsOf(c, t),
        since: Number.isFinite(said) ? { at: said, mine: true } : { at: Date.parse(c.created_at) || 0, mine: false },
      });
    },
    close() {
      closed = true;
      unsubscribe();
      if (soon !== null) clearTimer(soon);
      if (tick !== null) clearTimer(tick);
      soon = tick = null;
    },
  };
}
