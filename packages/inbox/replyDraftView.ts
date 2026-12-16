import { useState, useSyncExternalStore, type SetStateAction } from 'react';
import type { ReplyDraftState } from './replyDraftKeys';

function draftView() {
  let state: ReplyDraftState = { loadedFor: null, draft: null, conflict: null, tooLong: false, failed: false };
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: SetStateAction<ReplyDraftState>) {
      state = typeof next === 'function' ? next(state) : next;
      for (const listener of listeners) listener();
    },
  };
}

export type DraftView = ReturnType<typeof draftView>;

/**
 * An open field draws its own words and the stamp draws its own time. Confirming plain text changes neither
 * the pane nor its send controls. Keep every revision for the next render (in particular, closing the box),
 * and always wake the pane on a first read, an offer, a conflict, a failure or a change involving other fields.
 */
export function useDraftView(threadId: string, open: boolean) {
  const [view] = useState(draftView);
  const snapshot = () => {
    const s = view.read();
    const d = s.draft;
    return open && s.loadedFor === threadId && s.conflict === null && s.unsaved == null && !s.tooLong && !s.failed && !s.offer &&
      !d?.files?.length && !d?.quote && !d?.recipients?.length && !d?.mentions?.length ? null : s;
  };
  useSyncExternalStore(view.subscribe, snapshot, snapshot);
  return view;
}
