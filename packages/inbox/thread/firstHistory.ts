import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { firstWindow } from '../panes/firstWindow';
import { FOLD_STEP, type FoldState } from './helpers';

// The server only omits a prefix of the first hidden run. Add its real
// IDs to the existing fold without resetting any steps taken in the meantime.
export function completeFold(fold: FoldState, thread: InboxThread): FoldState {
  if (!fold.omitted || firstWindow(thread)) return fold;
  const first = fold.hidden[0]?.[0];
  const end = thread.messages.findIndex(message => message.id === first);
  const ids = thread.messages.slice(1, end < 0 ? 1 + fold.omitted : end).map(message => message.id);
  return { ...fold, omitted: undefined, hidden: [[...ids, ...fold.hidden[0]!], ...fold.hidden.slice(1)] };
}

export function useFirstHistory(thread: InboxThread, body: RefObject<HTMLElement | null>,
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
  useLayoutEffect(() => {
    if (pending.current?.id !== thread.thread_id) pending.current = null;
    if (partial) return;
    const action = pending.current?.action;
    pending.current = null;
    if (action === 'expand') expand();
    else if (action) step(0, action === 'all');
  });
  useEffect(() => {
    if (!partial) return;
    if (needed) ask();
    const feed = body.current;
    if (!feed) return;
    let last = feed.scrollTop;
    const scroll = () => {
      if (feed.scrollTop < last) ask();
      last = feed.scrollTop;
    };
    feed.addEventListener('scroll', scroll, { passive: true });
    return () => feed.removeEventListener('scroll', scroll);
  }, [thread.thread_id, partial, needed]);
  return {
    expand: () => partial ? ask('expand') : expand(),
    step(index: number, all: boolean, remaining: number) {
      if (partial && index === 0) {
        if (all || remaining <= FOLD_STEP) return ask(all ? 'all' : 'step');
        ask();
      }
      step(index, all);
    },
  };
}
