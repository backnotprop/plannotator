/**
 * When a thread was just starred, so its star can pop once. The list redraws and a row can mount for many reasons;
 * only the person's own starring in this window, a moment ago, plays the motion. Pure timing, nothing stored.
 * The star itself is drawn at once (rowActions.ts); the pop waits until the write is saved, so a star that is refused
 * never pops before it goes away.
 */
import { useSyncExternalStore } from 'react';

const POP_WINDOW_MS = 1500;

let last: { threadId: string; at: number } | null = null;
const listeners = new Set<() => void>();

/** Called once a star is saved: the stars drawn already (the row's, the sidebar's) take the pop now. */
export function noteStarred(threadId: string): void {
  last = { threadId, at: Date.now() };
  for (const listener of listeners) listener();
}

/** Write a star (or unstar), and only once it is saved let the new star pop. A refusal throws, and nothing pops. */
export async function saveStar(threadId: string, starring: boolean, write: () => Promise<unknown>): Promise<void> {
  await write();
  if (starring) noteStarred(threadId);
}

/** A thread's star (or, with no id, any star) was starred in the last moment. */
export function starPopping(threadId?: string): boolean {
  if (!last || Date.now() - last.at > POP_WINDOW_MS) return false;
  return threadId === undefined || last.threadId === threadId;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = () => last;

/** `starPopping`, for a star on screen: it draws again when a star is saved, even where nothing else changed. */
export function useStarPop(threadId?: string): boolean {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return starPopping(threadId);
}
