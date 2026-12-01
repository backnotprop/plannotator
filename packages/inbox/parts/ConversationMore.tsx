import { useEffect, useRef } from 'react';
import type { InboxConversationFilter } from '@plannotator/core/inbox-conversations';
import { plural } from '../format';

export interface ConversationMoreProps {
  loaded: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  filtered: boolean;
  filter: InboxConversationFilter;
  onMore: () => void;
  /** Read the list again (a failed first read has no next page to ask for). */
  onRetry: () => void;
  onClear: () => void;
}

const EMPTY_WORDS: Record<InboxConversationFilter, string> = {
  all: 'No conversations match.',
  unread: 'Nothing unread.',
  attention: 'Nothing needs your attention.',
};

/**
 * The unified list's end: placeholders while the first page comes, the line saying what is shown of how many with
 * Load more (and the same load when the end scrolls near), an empty state that names the filter and clears it, and a
 * failed read with its retry. Nothing here reads the whole list: a page is bounded and the rest waits for a request.
 */
export function ConversationMore(props: ConversationMoreProps) {
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasMore, loadingMore, onMore, error } = props;
  // Near the end of the loaded rows the next page comes by itself; the button stays for a keyboard or a blocked observer.
  useEffect(() => {
    const el = sentinel.current;
    // A failing read is not asked again by itself while the end stays on screen: Try again is the person's.
    if (!el || !hasMore || loadingMore || error || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && onMore(), { rootMargin: '0px 0px 400px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, error, onMore, props.loaded]);

  if (props.loading) {
    return (
      <div className="ib-cskel" aria-busy="true" aria-label="Loading conversations" data-conv-loading="">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="ib-cskel-row" />
        ))}
      </div>
    );
  }
  if (props.loaded === 0 && !props.error) {
    return (
      <div className="ib-cempty" data-conv-empty="">
        <p>{props.filtered ? EMPTY_WORDS[props.filter] : 'No conversations yet.'}</p>
        {props.filtered && (
          <button type="button" className="ib-lnk" onClick={props.onClear}>
            Show all conversations
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="ib-cmore" data-conv-more="">
      {props.error && (
        <p className="ib-cerr" role="alert" data-conv-error="">
          {props.error}{' '}
          <button type="button" className="ib-lnk" onClick={props.onRetry}>
            Try again
          </button>
        </p>
      )}
      {props.hasMore ? (
        <>
          <div ref={sentinel} aria-hidden="true" />
          <p className="ib-cmore-l" data-conv-shown="">
            Showing {props.loaded} of {plural(props.total, 'conversation')}
          </p>
          <button type="button" className="ib-btn ib-sm" data-conv-load-more="" disabled={props.loadingMore} onClick={props.onMore}>
            {props.loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </>
      ) : (
        props.loaded > 0 && (
          <p className="ib-cmore-l" data-conv-shown="">
            {plural(props.total, 'conversation')}
          </p>
        )
      )}
    </div>
  );
}
