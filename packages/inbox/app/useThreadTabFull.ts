/**
 * App's full screen state, which a thread's own tab starts in (threadTab.ts): the thread alone, no sidebar and no
 * list. Leaving full screen there ("‹ Inbox", Escape, ⌘B) or closing the thread is the way back to the full
 * Inbox: the tab becomes an Inbox tab where it is.
 */

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { endThreadTab, startThreadTabs, threadTabNow } from '../threadTab';

export function useThreadTabFull(thread: string | null): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [full, setFull] = useState(() => threadTabNow() !== null && threadTabNow() === thread);
  useEffect(() => startThreadTabs(), []);
  // Full screen once on: its end (or another thread on screen) ends the own tab. A stacked window, where full screen
  // does not draw, keeps the state on, so the own tab lasts until the thread closes.
  const wasFull = useRef(full);
  useEffect(() => {
    if (full) wasFull.current = true;
    const own = threadTabNow();
    if (own && ((wasFull.current && !full) || thread !== own)) endThreadTab();
  }, [full, thread]);
  return [full, setFull];
}
