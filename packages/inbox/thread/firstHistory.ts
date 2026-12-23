import { useEffect, useRef } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { firstWindow } from '../panes/firstWindow';
import { FOLD_STEP, type FoldState } from './helpers';

// The server only omits a prefix of the first hidden run. Add its real
// IDs to the existing fold without resetting any steps taken in the meantime.
export function completeFold(fold: FoldState, thread: InboxThread): FoldState {
  if (!fold.omitted || fold.threadId !== thread.thread_id || firstWindow(thread)) return fold;
  const first = fold.hidden[0]?.[0];
  const end = thread.messages.findIndex(message => message.id === first);
  const ids = thread.messages.slice(1, end < 0 ? 1 + fold.omitted : end).map(message => message.id);
  return { ...fold, omitted: undefined, hidden: [[...ids, ...fold.hidden[0]!], ...fold.hidden.slice(1)] };
}

export function useFirstHistory(thread: InboxThread,
  load: (() => Promise<unknown>) | undefined, needed: boolean, step: (index: number, all: boolean) => void, expand: () => void) {
  const partial = !!firstWindow(thread);
  const pending = useRef<{ id: string; action?: 'expand' | 'step' | 'all' } | null>(null);
  const ask = (action?: 'expand' | 'step' | 'all') => {
    if (!partial || !load) return;
    const id = thread.thread_id;
    if (pending.current?.id === id) {
      if (action) pending.current.action = action;
      return;
    }
    const request = pending.current = { id, action };
    void load().then(result => {
      if (!result && pending.current === request) pending.current = null;
    });
  };
  // Replay after layout. The thread consumes its scroll anchor in a layout
  // effect, and this action needs to anchor the *next* render.
  useEffect(() => {
    if (pending.current?.id !== thread.thread_id) pending.current = null;
    if (partial) return;
    const action = pending.current?.action;
    pending.current = null;
    if (action === 'expand') expand();
    else if (action) step(0, action === 'all');
  });
  // Initial placement, image loads and the dock can all scroll the feed.
  // The first step is already local, so only an explicit action needs more.
  useEffect(() => {
    if (partial && needed) ask();
  }, [thread.thread_id, partial, needed]);
  return {
    expand: () => partial ? ask('expand') : expand(),
    step(index: number, all: boolean, remaining: number) {
      if (partial && index === 0) {
        if (all || remaining < FOLD_STEP) return ask(all ? 'all' : 'step');
        ask();
      }
      step(index, all);
    },
  };
}
