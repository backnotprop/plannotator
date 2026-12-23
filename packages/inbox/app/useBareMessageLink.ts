/**
 * An Inbox address with only `#msg=` (no thread): the message's thread is looked up (threadRefs/messageLink.ts) and
 * the address becomes the usual thread and message one. Not found: the `msg` goes and `onMissing` says so.
 */

import { useEffect } from 'react';
import { useMessageLink } from '../threadRefs/messageLink';
import { readRoute, type Route } from './route';
import { writeRoute } from './writeRoute';

export function useBareMessageLink(route: Route, onMissing: () => void): void {
  // A direct link can arrive before the list or even the linked machines are known.
  // Replace only this entry so Back still goes to the page before the link.
  const bareMessage = route.page === 'inbox' && !route.thread ? route.msg ?? null : null;
  const messageLink = useMessageLink(bareMessage);
  useEffect(() => {
    if (!bareMessage || messageLink.isFetching || messageLink.isPending) return;
    const here = readRoute();
    if (here.thread || here.msg !== bareMessage) return;
    if (messageLink.data) writeRoute({ ...here, thread: messageLink.data }, { replace: true });
    else {
      writeRoute({ ...here, msg: null }, { replace: true });
      onMissing();
    }
  }, [bareMessage, messageLink.isFetching, messageLink.isPending, messageLink.data]);
}
