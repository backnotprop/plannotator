import { useEffect, useRef } from 'react';
import { createLinkRetry, setPageLinkRetry } from '../linkRetry';

export { linkFailed } from '../linkRetry';
import { inboxEventsDown, inboxEventsHeardSince, inboxEventsWatched, nudgeInboxEvents } from '../sharedEvents';

/**
 * The window's one retry loop for a link that fails fast (linkRetry.ts), reading the list with `read` (`true` when it
 * landed, else why it failed). Reads that fail reach it through `linkFailed`.
 */
export function useLinkRetry(read: () => Promise<unknown>): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const loop = createLinkRetry(
      { read: () => latest.current(), reopen: () => nudgeInboxEvents(true), heardSince: inboxEventsHeardSince, down: inboxEventsDown },
      { isVisible: () => document.visibilityState !== 'hidden', document, active: inboxEventsWatched },
    );
    setPageLinkRetry(loop);
    return () => {
      loop.stop();
      setPageLinkRetry(null);
    };
  }, []);
}
