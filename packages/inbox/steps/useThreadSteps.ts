/**
 * A thread's steps, kept current (approval "inbox-thread-steps"): read when the thread opens, again when a
 * steps line names it, when the live sessions move (a turn starts or ends, a session stops polling: presence; an Inbox
 * that sends the presence with it needs no read),
 * after a reconnect's catch-up, and once a minute while a list shows (an idle bar passing moves presence with
 * no event). Nothing while the switch is off: the server would answer none anyway.
 */

import { useEffect, useMemo } from 'react';
import type { InboxStepsPresence, InboxStepsWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { shownStepLists, stepsAfterStop } from './model';
import { useKeptState } from '../data/keptState';
import { tabShown } from '../data/shownPoll';
import { noteDeliveriesReads } from '../readCauses';

/**
 * What a steps change names: a thread, every thread (a reconnect, a catch-up: a steps line may have come
 * meanwhile), or `presence` (the live sessions moved: only a list on screen can change, so a thread showing none
 * does not read again).
 */
export type StepsChange = string | '*' | 'presence' | StepsCarried;
/** The live sessions moved, with what it changed: the presence of each thread's lists by id, and the threads whose run line moved. */
export interface StepsCarried {
  steps: Record<string, Record<string, InboxStepsPresence>>;
  runs: ReadonlySet<string>;
}
export type StepsSubscribe = (listener: (change: StepsChange) => void) => () => void;

const NO_LISTS: InboxStepsWire[] = [];

/** How often a shown list is read again with no event (presence crosses its 10 min and 2 h bars by time alone). */
export const STEPS_REFRESH_MS = 60_000;

/** The listeners a window keeps for steps changes; `emit` from the event stream, `subscribe` from each thread. */
export function createStepsBus(): { subscribe: StepsSubscribe; emit: (change: StepsChange) => void } {
  const listeners = new Set<(change: StepsChange) => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (change) => {
      for (const listener of [...listeners]) listener(change);
    },
  };
}

/**
 * `parked`: the pane is kept off the page. Nothing is read while it is, nor while the tab is hidden: what would have
 * read then (an event, the timer) reads once when it shows again. A read that brings the same lists draws nothing.
 */
export function useThreadSteps(threadId: string, on: boolean, subscribe: StepsSubscribe | null, read: (threadId: string) => Promise<{ on: boolean; steps: InboxStepsWire[] }> = inboxApi.threadSteps, parked = false): InboxStepsWire[] {
  const [lists, keepLists, setLists] = useKeptState<{ thread: string; lists: InboxStepsWire[] }>({ thread: threadId, lists: [] });
  useEffect(() => {
    if (!on) {
      setLists({ thread: threadId, lists: [] });
      return;
    }
    // Parked: no reads; coming back runs this again, which reads once.
    if (parked) return;
    let live = true;
    let seq = 0;
    let landed = 0;
    let drawn: InboxStepsWire[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** Whether the last read showed a list: presence moving reads again only then. */
    let showing = false;
    /** A read that came due while the tab was hidden: it runs when the tab shows. */
    let owed = false;
    const load = () => {
      if (!tabShown()) {
        owed = true;
        return;
      }
      const mine = ++seq;
      read(threadId)
        .then((answer) => {
          // Only the newest read lands: an older one answering late never puts back an old list.
          if (!live || mine !== seq) return;
          landed = mine;
          const shown = answer.on ? shownStepLists(answer.steps) : [];
          showing = shown.length > 0;
          drawn = shown;
          keepLists({ thread: threadId, lists: shown });
          if (timer) clearTimeout(timer);
          timer = shown.length > 0 ? setTimeout(load, STEPS_REFRESH_MS) : null;
        })
        .catch(() => {
          // A failed read keeps what shows; the next event or the timer reads again.
          if (!live || mine !== seq) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(load, STEPS_REFRESH_MS);
        });
    };
    load();
    const unsubscribe = subscribe?.((change) => {
      if (typeof change === 'object') {
        const presence = Object.hasOwn(change.steps, threadId) ? change.steps[threadId]! : null;
        if (!presence) return;
        // A read on its way may have been answered before this: it is made again, and only the last one lands.
        if (landed !== seq) return load();
        drawn = drawn.map((list) => (presence[list.id] ? { ...list, presence: presence[list.id]! } : list));
        keepLists({ thread: threadId, lists: drawn });
        return;
      }
      if (change === 'presence' && showing && tabShown()) noteDeliveriesReads('steps');
      if (change === 'presence' ? showing : change === '*' || change === threadId) load();
    });
    const back = () => {
      if (!owed || !tabShown()) return;
      owed = false;
      load();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      document.removeEventListener('visibilitychange', back);
    };
  }, [threadId, on, subscribe, read, parked]);
  // Another thread's lists never show while the new one's first read is out.
  return lists.thread === threadId ? lists.lists : NO_LISTS;
}

export function useStepsAfterStop(lists: InboxStepsWire[], stopped: string | null): InboxStepsWire[] {
  return useMemo(() => stepsAfterStop(lists, stopped), [lists, stopped]);
}
