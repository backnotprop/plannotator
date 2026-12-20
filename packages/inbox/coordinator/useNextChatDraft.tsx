import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { InboxReplyQuote } from '@plannotator/core/inbox-types';
import { createReplyText } from '../replyText';

/**
 * During Send the draft on the owning Inbox still belongs to the outgoing reply.
 * Keep new words and their quote in this tab until that claim ends. On refusal the original
 * draft still owns its quote, uploads and picks. Never send those with the new text.
 */
function buffer(thread: string | null, kind: 'reply' | 'quote') {
  const key = 'plannotator-inbox-next-' + kind + ':' + thread;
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

function readQuote(raw: string): InboxReplyQuote | null {
  if (!raw) return null;
  try {
    const q = JSON.parse(raw);
    if (typeof q?.of === 'string' && (q.words === undefined || typeof q.words === 'string')) return q;
  } catch { /* Ignore a stale entry. */ }
  return null;
}

export function useNextChatDraft(thread: string | null, sending: boolean, loaded: boolean, occupied: boolean,
  change: (words: string) => void, setQuote: (quote: InboxReplyQuote | null) => void) {
  const next = useMemo(() => buffer(thread, 'reply'), [thread]);
  const selection = useMemo(() => buffer(thread, 'quote'), [thread]);
  const raw = useSyncExternalStore(selection.subscribe, selection.get, () => '');
  const quote = useMemo(() => readQuote(raw), [raw]);
  const typed = useSyncExternalStore(next.subscribe, () => next.get().trim().length > 0, () => false);
  const started = typed || !!quote;
  const [review, setReview] = useState<typeof next | null>(null);
  const both = !!thread && started && !sending && loaded && occupied;
  const earlier = review === next;
  useLayoutEffect(() => {
    if (!thread || !loaded || sending) return;
    if (started && !occupied) {
      // The draft save reads its quote as soon as the words change.
      if (quote) setQuote(quote);
      if (typed) change(next.get());
      selection.set('');
      next.set('');
    }
    if (!both) setReview(null);
  }, [thread, next, sending, loaded, typed, occupied, both, change, started, quote, selection, setQuote]);

  const field = thread && (sending || (started && !earlier)) ? next : undefined;
  return {
    field, quote, typed,
    clear: () => { next.set(''); selection.set(''); },
    selectQuote: field ? (q: InboxReplyQuote | null) => selection.set(q ? JSON.stringify(q) : '') : setQuote,
    showingNext: started && !earlier,
    choice: both && (
      <div className="ib-rnote" data-chat-drafts="">
        <button type="button" className="ib-btn" onClick={() => setReview(earlier ? null : next)}>
          {earlier ? 'Return to new draft' : 'Review unsent reply'}
        </button>
      </div>
    ),
  };
}
