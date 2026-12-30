import { useEffect, useState } from 'react';
import type { InboxSessionReopen } from '@plannotator/core/inbox-session-reopen';
import { apiGet } from '../api';
import { threadUrl } from '../inboxUrl';

type Reopens = Readonly<Record<string, InboxSessionReopen>>;
const NONE: Reopens = {};

/** How to get back to a thread's sessions, read once as its menu opens, from the computer the thread lives on. An older Inbox answers none. */
export function useSessionReopen(threadId: string, sessions: readonly string[]): Reopens {
  const [found, setFound] = useState<Reopens>(NONE);
  const asked = sessions.map(encodeURIComponent).join(',');
  useEffect(() => {
    if (!asked) return;
    let here = true;
    void apiGet<{ reopen?: Reopens }>(threadUrl(threadId, '/sessions', `reopen=${asked}`)).then((answer) => { if (here) setFound(answer.reopen ?? NONE); }).catch(() => {});
    return () => { here = false; };
  }, [threadId, asked]);
  return found;
}
