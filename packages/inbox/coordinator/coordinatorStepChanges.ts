import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { inboxStepsProgress } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { shownStepLists } from '../steps/model';
import { peekSteps } from './coordinatorPeekModel';
import type { StepsSubscribe } from '../steps/useThreadSteps';
import type { CoordinatorLines } from './useCoordinatorLines';

type Lines = CoordinatorLines['byId'];

// One subscription per panel. A folded or virtualized row picks up its revision on mount.
// Keep a hidden panel's changes until it shows, without fetching while a worker tab covers it.
function changes() {
  const revisions = new Map<string, number>();
  const pending = new Set<string>();
  const listeners = new Map<string, () => void>();
  let next = 0;
  function change(id: string) {
    revisions.set(id, ++next);
    listeners.get(id)?.();
  }
  return {
    revision: (id: string) => revisions.get(id) ?? 0,
    subscribe(id: string, notify: () => void) {
      listeners.set(id, notify);
      return () => { listeners.delete(id); };
    },
    watch(lines: Lines, visible: boolean, subscribe?: StepsSubscribe) {
      for (const id of revisions.keys()) if (!lines.has(id)) revisions.delete(id);
      for (const id of pending) {
        if (!lines.has(id)) pending.delete(id);
        else if (visible) {
          pending.delete(id);
          change(id);
        }
      }
      return subscribe?.((id) => {
        // Presence and reconnect already have their own paths. Neither should read every worker.
        if (typeof id === 'object' || !lines.has(id)) return;
        if (visible) change(id);
        else pending.add(id);
      });
    },
  };
}

export const PanelSteps = createContext<ReturnType<typeof changes> | null>(null);

export function usePanelSteps(lines: Lines, visible: boolean, subscribe?: StepsSubscribe) {
  const [panel] = useState(changes);
  useLayoutEffect(() => panel.watch(lines, visible, subscribe), [lines, panel, visible, subscribe]);
  return panel;
}

function useStepRevision(id: string) {
  const panel = useContext(PanelSteps);
  const subscribe = useCallback((notify: () => void) => panel?.subscribe(id, notify) ?? (() => {}), [panel, id]);
  return useSyncExternalStore(subscribe, () => panel?.revision(id) ?? 0, () => 0);
}

/** A named event and an open peek share one read, even when only a step's words changed. */
export function useRowSteps(threadId: string, count: string, open: boolean) {
  const revision = useStepRevision(threadId);
  const [got, setGot] = useState<{ thread: string; revision: number; base: string | null; count: string; peek: ReturnType<typeof peekSteps> | null } | null>(null);
  // When the list catches up, retire the override. Reusing an earlier count must not bring it back.
  if (got && ((got.base !== null && got.base !== count) || (!open && got.peek))) {
    setGot({ ...got, base: got.base === count ? count : null, peek: open ? got.peek : null });
  }
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open && (!revision || got?.revision === revision)) return;
    let live = true;
    const controller = new AbortController();
    setFailed(false);
    inboxApi.threadSteps(threadId, controller.signal)
      .then((answer) => {
        if (!live) return;
        const lists = answer.on ? shownStepLists(answer.steps) : [];
        const { done, total } = inboxStepsProgress(lists[0]?.steps ?? []);
        setGot({ thread: threadId, revision, base: count, count: total ? `${done}/${total}` : '', peek: open ? peekSteps(lists) : null });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [threadId, count, open, revision, attempt]);
  const current = got?.thread === threadId ? got : null;
  // Once the list itself has moved on, its newer count wins.
  return { count: current?.revision && current.base === count ? current.count : count, got: current?.peek, failed, retry: () => setAttempt((n) => n + 1) };
}
