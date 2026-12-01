/**
 * Multiple Inboxes: a number that changes whenever the reads ask for another Inbox (the person switched, the server
 * named another, the feature went on or off: `onInboxShownChange`). A read of the Inbox shown that lives in an effect
 * (Settings' Archived and its count, Activity) puts it among the effect's inputs, so it reads again for the Inbox now
 * shown. With the feature off from the start it never changes, so nothing reads more than before.
 */
import { useEffect, useState } from 'react';
import { onInboxShownChange } from './current';

export function useInboxShownReads(): number {
  const [reads, setReads] = useState(0);
  useEffect(() => onInboxShownChange(() => setReads((n) => n + 1)), []);
  return reads;
}
