/**
 * The list first: the window's warm-ups wait until the first list read has landed (or failed), then go one at a time.
 *
 * On a slow link everything the page asks for shares the one link. At load the window used to start, beside the list
 * read, work the first screen does not draw: the review reader's chunk and the search and post chunks, the highlighter
 * and its diff code (WarmCodeHighlight), Decision mode's read of every open decision (`GET /api/inbox/decisions`) and
 * Tidy's plan. On a slow connection they slowed the list itself. They now wait for the first list read, and then go
 * in order, one at a time, never while the person waits on something of their own (warmQueue.ts).
 *
 * Only warm-ups wait. Anything a person opens loads at once as before: a guided review's reader (ReaderPart), ⌘K, a
 * thread's code (threadDrawReady.ts) and a thread's "Decide these N" (useDecideSitting's watch) ask for what they
 * need themselves. Outside InboxApp (no queue) nothing waits.
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { WarmCodeHighlight } from './components/WarmCodeHighlight';
import { GuideReaderPart, PlatformPostPart, SearchPalettePart } from './lazyParts';
import { createWarmQueue, setCurrentWarmQueue, type WarmQueue, type WarmStep } from './warmQueue';
import { useWarmQueue, WarmQueueContext } from './warmTurn';

const OPEN = () => () => {};
const isOpen = () => true;
/** Open with no queue (outside InboxApp). */
const useOpen = (queue: WarmQueue | null) => useSyncExternalStore(queue?.subscribe ?? OPEN, queue?.isOpen ?? isOpen, queue?.isOpen ?? isOpen);

/** The window's code, each in its turn (a part already in, or loading for someone's open, settles at once). */
const PARTS: readonly [WarmStep, { warm: () => Promise<unknown> }][] = [
  ['reader', GuideReaderPart],
  ['search', SearchPalettePart],
  ['post', PlatformPostPart],
];

/** The window's queue, and the warm-ups in it. WarmCodeHighlight mounts at once: it keeps the themes a read draws in. */
export function WindowWarmups({ children }: { children: ReactNode }) {
  const [queue] = useState(() => createWarmQueue());
  useEffect(() => {
    setCurrentWarmQueue(queue);
    const withdraw = PARTS.map(([step, part]) => queue.offer(step, () => part.warm()));
    return () => {
      for (const take of withdraw) take();
      setCurrentWarmQueue(null);
    };
  }, [queue]);
  return (
    <WarmQueueContext.Provider value={queue}>
      <WarmCodeHighlight />
      {children}
    </WarmQueueContext.Provider>
  );
}

/** Opens the window's queue once the first list read was tried (`tried`: landed or failed); true from then on. */
export function useFirstListShown(tried: Promise<unknown>): boolean {
  const queue = useWarmQueue();
  useEffect(() => {
    if (queue) void tried.then(queue.open);
  }, [queue, tried]);
  return useOpen(queue);
}
