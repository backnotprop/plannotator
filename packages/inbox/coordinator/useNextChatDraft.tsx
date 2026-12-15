import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createReplyText } from '../replyText';

/**
 * During Send the draft on the owning Inbox still belongs to the outgoing reply.
 * Keep any new typing in this tab until that claim ends. On refusal the original
 * draft still owns its quote, uploads and picks. Never send those with the new text.
 */
function buffer(thread: string | null) {
  const key = 'plannotator-inbox-next-reply:' + thread;
  const text = createReplyText();
  if (thread) {
    try { text.set(sessionStorage.getItem(key) ?? ''); } catch { /* storage unavailable */ }
    text.subscribe(() => {
      try {
        if (text.get()) sessionStorage.setItem(key, text.get());
        else sessionStorage.removeItem(key);
      } catch { /* The editor still holds the words. */ }
    });
  }
  return text;
}

export function useNextChatDraft(thread: string | null, sending: boolean, loaded: boolean, occupied: boolean, change: (words: string) => void) {
  const next = useMemo(() => buffer(thread), [thread]);
  const typed = useSyncExternalStore(next.subscribe, () => next.get().length > 0, () => false);
  const [review, setReview] = useState<typeof next | null>(null);
  const both = !!thread && typed && !sending && loaded && occupied;
  const earlier = review === next;
  useLayoutEffect(() => {
    if (!thread || !loaded || sending) return;
    if (typed && !occupied) {
      change(next.get());
      next.set('');
    }
    if (!both) setReview(null);
  }, [thread, next, sending, loaded, typed, occupied, both, change]);

  return {
    field: thread && (sending || (typed && !earlier)) ? next : undefined,
    showingNext: typed && !earlier,
    choice: both && (
      <div className="ib-rnote" data-chat-drafts="">
        <button type="button" className="ib-btn" onClick={() => setReview(earlier ? null : next)}>
          {earlier ? 'Return to new draft' : 'Review unsent reply'}
        </button>
      </div>
    ),
  };
}
