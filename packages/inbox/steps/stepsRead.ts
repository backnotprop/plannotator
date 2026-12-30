/**
 * The checklist a row counts, for its card (components/RowSteps.tsx). A list changes without its row's counts moving
 * (a note), so what an earlier card read shows at once and every opening reads again; cards open together share one read.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { inboxStepsNewestFirst, type InboxStepsWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';

/** `none`: the read brought no list (it failed, or the thread's computer has an older Inbox). */
export type CountedSteps = InboxStepsWire | 'none' | null;

interface Read {
  list: CountedSteps;
  users: number;
  end: AbortController | null;
}

const KEPT = 40;
const reads = new Map<string, Read>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

async function load(thread: string, read: Read) {
  const end = (read.end = new AbortController());
  const steps = await inboxApi.threadSteps(thread, end.signal).then((answer) => answer.steps, () => null);
  if (read.end !== end) return;
  read.end = null;
  const counted = steps && [...steps].sort(inboxStepsNewestFirst).find((list) => list.steps.length > 0);
  if (counted) read.list = counted;
  else if (steps || !read.list) read.list = 'none';
  changed();
}

function hold(thread: string): () => void {
  const read = reads.get(thread) ?? { list: null, users: 0, end: null };
  if (read.list === 'none' && read.users === 0) read.list = null;
  // Last used, last to go.
  reads.delete(thread);
  reads.set(thread, read);
  read.users += 1;
  if (!read.end) void load(thread, read);
  for (const [id, old] of reads) if (reads.size > KEPT && old.users === 0) reads.delete(id);
  changed();
  return () => {
    read.users -= 1;
    if (read.users > 0) return;
    read.end?.abort();
    read.end = null;
  };
}

export function useCountedSteps(thread: string): CountedSteps {
  useEffect(() => hold(thread), [thread]);
  return useSyncExternalStore(subscribe, () => reads.get(thread)?.list ?? null);
}
