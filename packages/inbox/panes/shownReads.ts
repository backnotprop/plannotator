import type { QueryClient } from '@tanstack/react-query';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxEvent, ListModel } from '../api';
import { machineAway } from '../data/machineStates';
import { heldThread, isThreadStale } from '../data/queries/thread';
import { machineOf } from '../inboxUrl';
import { listsThread, newRecordBatch, noteRecord, openThreadRead, type OpenThreadRead, type RecordBatch } from '../openThreadReads';
import { noteDeliveriesReads } from '../readCauses';
import type { KeyedSignal } from '../signal';
import { STALE_OPEN_MS } from '../threadFlights';
import type { PaneReads } from './paneReads';

/** How long the frames of a linked machine's records gather before its threads on screen are read again. */
export const MACHINE_THREAD_WAIT_MS = 80;

export interface ShownReadsDeps {
  reads: Pick<PaneReads, 'shown' | 'readOf' | 'refreshThread' | 'parkedThreads' | 'owe'>;
  latest: () => ListModel | null;
  filesSignals: KeyedSignal;
  /** Several panes can show (useRoutePanes `allowed`). Without, every read below is main's for the one open thread. */
  split: () => boolean;
  /** The address's thread (App's `routeRef`): the one open thread without the switch, as main reads it. */
  open: () => string | null;
  /**
   * Whether the held read of this thread has an own start's run line (`run.own`, inbox-own-start.ts). Its messages
   * carry no `launch`, and its agent connecting or its start command ending writes no record: only the live sessions
   * moving says so. Absent: none is.
   */
  ownStart?: (threadId: string) => boolean;
  /** Whether the held copy of this thread answers from this record of its machine, or a later one. Absent: never known. */
  has?: (threadId: string, seq: number) => boolean;
}

/**
 * The reads that follow every thread on screen, in whichever pane (panes/model.ts), where one open thread was read
 * before: after records, on a catch-up or a refresh, and when a linked machine's frames name its threads.
 *
 * Without the switch the window has one pane, and each read here is main's for the address's thread, call for call:
 * the same thread, the same requests in the same order, the same promise awaited (none when no thread is open), and
 * a linked machine's frames on one timer.
 *
 * A pane kept off the page (ThreadPanes.tsx) is not on screen: its thread is not read, only owed the read (paneReads.ts
 * `owe`), which it gets once when it is back.
 */
export function createShownReads({ reads, latest, filesSignals, split, open, ownStart, has }: ShownReadsDeps) {
  let runsNamed = false;
  const machineTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; seq: number }>();
  let single: { timer: ReturnType<typeof setTimeout>; thread: string; seq: number } | null = null;
  const shown = (): readonly string[] => {
    if (split()) return reads.shown();
    const thread = open();
    return thread ? [thread] : [];
  };
  /** The threads off the page these reads would have read (`which`): each is owed one. */
  const owe = (which: (threadId: string) => boolean) => {
    if (split()) for (const threadId of reads.parkedThreads()) if (which(threadId)) reads.owe(threadId);
  };
  // Started from the Inbox by its root, or by a reply (a new session, or a resumed one): either has a run line. A
  // swarm's members' states (swarm/) come from the live sessions with the read too, as does an own start's run line.
  const isLaunched = (id: string) =>
    reads.readOf(id).loaded?.thread_id === id && (!!reads.readOf(id).loaded?.messages.some((m) => m.launch) || !!reads.readOf(id).loaded?.swarm || !!ownStart?.(id));
  const onMachine = (machines: ReadonlySet<string>) => (id: string) => {
    const owner = machineOf(id);
    return owner !== null && machines.has(owner);
  };
  /** What `records` owe the thread on screen (`remote`: they are this Inbox's records and it is a linked machine's thread). */
  const readOf = (records: RecordBatch, threadId: string, remote: boolean): OpenThreadRead => {
    const { load, loaded, loadedAt } = reads.readOf(threadId);
    return openThreadRead(records, {
      threadId,
      remote,
      loaded,
      loadedAt,
      now: Date.now(),
      settled: load === null || load.threadId !== threadId,
      listed: listsThread(latest(), threadId),
      // A linked computer's moves gather for seconds before they are told here (inbox-peer-link.ts `deliveriesMs`): its own records read its threads.
      runsNamed: runsNamed && machineOf(threadId) === null,
    });
  };
  /** Each thread read again; none, nothing to wait for; one, its own read, as main awaited it. */
  const readAll = (threads: readonly string[]): Promise<unknown> | null =>
    threads.length === 0
      ? null
      : threads.length === 1
        ? reads.refreshThread(threads[0]!)
        : Promise.all(threads.map((id): Promise<InboxThread | null> => reads.refreshThread(id)));
  return {
    shown,
    /** The thread a run of the person's pick saves on `saved` reads for: that pane's, or without the switch the address's (main's). */
    ownOpen: (saved: string | null): string | null => (split() ? saved : open()),
    /** Each thread on screen, read again: a catch-up, a refresh, after the person's own write. Null: none on screen. */
    all: () => {
      owe(() => true);
      return readAll(shown());
    },
    /**
     * The records of a pause (openThreadReads.ts): each thread on screen reads what they owe it. One they owe nothing
     * is read anyway when the list read that came with them no longer lists it (deleted elsewhere, which no record says).
     */
    afterRecords: (records: RecordBatch, listRead: Promise<ListModel | null>): Promise<unknown> => {
      const owed: string[] = [];
      // A linked machine's thread reads on every record here, except while that machine is away: the read could only
      // fail (after up to 5 s on the server, and a poke of the link each time), and it is read once that machine is back.
      const readFor = (threadId: string): OpenThreadRead => {
        const owner = machineOf(threadId);
        return owner && machineAway(owner) ? 'none' : readOf(records, threadId, owner !== null);
      };
      owe((threadId) => readFor(threadId) !== 'none');
      // One off the page the list no longer lists is owed its read too, so its pane closes once back.
      void listRead.then((next) => owe((threadId) => !listsThread(next, threadId)));
      for (const threadId of shown()) {
        const read = readFor(threadId);
        if (read === 'thread') {
          owed.push(threadId);
          continue;
        }
        if (read === 'files') filesSignals.emit(threadId);
        void listRead.then((next) => {
          if (shown().includes(threadId) && !listsThread(next, threadId)) void reads.refreshThread(threadId);
        });
      }
      return readAll(owed) ?? Promise.resolve(null);
    },
    /** A list read after a deletion's frame (`event: pins`): a thread on screen it no longer lists is read again, so it says it is gone. */
    afterDeletion: (next: ListModel): void => {
      owe((threadId) => !listsThread(next, threadId));
      void readAll(shown().filter((threadId) => !listsThread(next, threadId)));
    },
    /**
     * A record from a linked machine: its threads on screen read again in batches as its frames arrive, by the rule this Inbox's
     * own records follow for its own threads (openThreadReads.ts `openThreadRead`, which the server test
     * inbox-open-thread-reads.test.ts holds to every kind of write): the thread the record names; every one of that
     * machine's threads for a record that names none (a project, a card, a kind this build does not know); and one whose
     * read can move with no record naming it (launched, not listed, a read that failed, a repo not known yet or older
     * than INBOX_REPO_TTL_MS) on any record of that machine. Its steps and PR records never come here (eventFrames.ts).
     */
    machineFrame: (machine: string, record: InboxEvent | null = null) => {
      const batch = newRecordBatch();
      noteRecord(batch, record);
      const decide = (threadId: string): OpenThreadRead => (machineOf(threadId) === machine ? readOf(batch, threadId, false) : 'none');
      const concerns = (threadId: string) => {
        const read = decide(threadId);
        if (read === 'files') filesSignals.emit(threadId);
        return read === 'thread';
      };
      // Owed only because the record names the thread: a read that lands meanwhile and has the record (a Send's) will do.
      const besides = newRecordBatch();
      noteRecord(besides, record, true);
      const seqFor = (threadId: string) => (readOf(besides, threadId, false) !== 'thread' && Number.isSafeInteger(record?.seq) ? record!.seq : Infinity);
      if (!split()) {
        // Main's: the open thread of that machine, on one timer whichever thread set it.
        const thread = open();
        if (!thread || !concerns(thread)) return;
        if (single) {
          single.seq = single.thread === thread ? Math.max(single.seq, seqFor(thread)) : Infinity;
          single.thread = thread;
          return;
        }
        const timer = setTimeout(() => {
          const latest = single;
          single = null;
          if (latest && !has?.(latest.thread, latest.seq)) void reads.refreshThread(latest.thread);
        }, MACHINE_THREAD_WAIT_MS);
        single = { thread, timer, seq: seqFor(thread) };
        return;
      }
      owe((threadId) => decide(threadId) !== 'none');
      for (const threadId of shown()) {
        if (!concerns(threadId)) continue;
        const waiting = machineTimers.get(threadId);
        if (waiting) {
          waiting.seq = Math.max(waiting.seq, seqFor(threadId));
          continue;
        }
        const owed = {
          seq: seqFor(threadId),
          timer: setTimeout(() => {
            machineTimers.delete(threadId);
            if (shown().includes(threadId) && !has?.(threadId, owed.seq)) void reads.refreshThread(threadId);
          }, MACHINE_THREAD_WAIT_MS),
        };
        machineTimers.set(threadId, owed);
      }
    },
    /** Held writes settled (or one was delivered) on these machines: their threads on screen show them now. */
    onMachines: (machines: ReadonlySet<string>) => {
      owe(onMachine(machines));
      return readAll(shown().filter(onMachine(machines)));
    },
    /**
     * The live sessions moved: a launched thread on screen reads its run line again, a swarm's thread its members' states.
     * `runs`: the threads whose run line moved, when the Inbox names them; a swarm's and an own start's are not among them.
     */
    launched: (runs?: ReadonlySet<string>) => {
      runsNamed ||= runs !== undefined;
      const loaded = (id: string) => (reads.readOf(id).loaded?.thread_id === id ? reads.readOf(id).loaded : null);
      // A named one is read whatever its copy says: the frame can come before the answer of the Send that started the agent.
      // None named: a thread whose first read is out is read again, since that read may be from before the move.
      const moved = (id: string) => (runs ? runs.has(id) || (isLaunched(id) && (!!loaded(id)?.swarm || !!ownStart?.(id))) : !loaded(id) || isLaunched(id));
      owe(moved);
      const launched = shown().filter(moved);
      noteDeliveriesReads('launched', launched.length);
      return readAll(launched);
    },
    stop: () => {
      for (const { timer } of machineTimers.values()) clearTimeout(timer);
      machineTimers.clear();
      if (single) clearTimeout(single.timer);
      single = null;
    },
  };
}

export type ShownReads = ReturnType<typeof createShownReads>;

/**
 * With the switch, each thread on screen (`shown`) left stale by any path is read after `ms`, unless a read made it
 * current meanwhile. Without it `shown` is empty, and main's `watchStaleOpen` (threadFlights.ts) watches the one open
 * thread instead.
 */
export function watchStaleShown(client: QueryClient, shown: () => readonly string[], read: (threadId: string) => void, ms = STALE_OPEN_MS): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const arm = (threadId: string) => {
    if (timers.has(threadId) || !heldThread(client, threadId) || !isThreadStale(client, threadId)) return;
    timers.set(
      threadId,
      setTimeout(() => {
        timers.delete(threadId);
        if (shown().includes(threadId) && heldThread(client, threadId) && isThreadStale(client, threadId)) read(threadId);
      }, ms),
    );
  };
  const stop = client.getQueryCache().subscribe((event) => {
    const threadId = event.query.queryKey[2];
    if (event.query.queryKey[1] === 'thread' && typeof threadId === 'string' && shown().includes(threadId)) arm(threadId);
  });
  return () => {
    stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}
