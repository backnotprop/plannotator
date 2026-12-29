/**
 * The questions and action items a row's hover card names (OpenCard.tsx). A row carries their counts alone, so they are
 * read while a card is open, from the read Decide uses. One request serves everything that asks for a thread at once;
 * it ends when the last of them goes, and what it brought serves until the row's decisions move.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { stripInlineMarkup } from '@plannotator/core/inline-markdown';
import { inboxApi, signalWithin } from '../api';
import { decideKeyOf } from '../decisions/model';
import { machineOf } from '../inboxUrl';

export interface OpenItem {
  /** `<message id>/<key>`, as a row's `waits` name it. */
  id: string;
  action: boolean;
  text: string;
  stopped: string | null;
  holds_up: readonly string[];
}

export const plainAsk = (text: string): string => stripInlineMarkup(text).replace(/\s+/g, ' ').trim();

/** Null while the read is out. */
export type OpenItems = readonly OpenItem[] | 'failed' | null;

interface Read {
  key: string;
  items: OpenItems;
  users: number;
  end: AbortController | null;
}

const READ_MS = 10_000;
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
  const within = signalWithin(READ_MS, end.signal);
  try {
    const { decisions } = await inboxApi.decisions([], [thread], machineOf(thread) !== null, within.signal);
    if (read.end !== end) return;
    // An older Inbox answers every thread's. A picked one waits in the reply draft: the row does not count it.
    read.items = decisions.filter((d) => d.thread.id === thread && d.question.state === 'open').map(({ id, question, command_preview }) => ({ id, action: question.kind === 'action', text: plainAsk(command_preview ?? question.prompt), stopped: question.stopped, holds_up: question.holds_up }));
  } catch {
    if (read.end !== end) return;
    read.items = 'failed';
  } finally {
    within.done();
  }
  read.end = null;
  changed();
}

function hold(thread: string, key: string): () => void {
  const kept = reads.get(thread);
  let read = kept;
  if (!read || read.key !== key || (read.items === 'failed' && read.users === 0)) read = { key, items: null, users: 0, end: null };
  // Last used, last to go.
  reads.delete(thread);
  reads.set(thread, read);
  read.users += 1;
  if (read.items === null && !read.end) void load(thread, read);
  if (read !== kept) changed();
  for (const [id, old] of reads) if (reads.size > KEPT && old.users === 0) reads.delete(id);
  const mine = read;
  return () => {
    mine.users -= 1;
    if (mine.users > 0 || !mine.end) return;
    const { end } = mine;
    mine.end = null;
    end.abort();
    if (reads.get(thread) === mine) reads.delete(thread);
  };
}

/** The open questions and action items of the row's thread, read now if they moved. */
export function useOpenItems(row: InboxListRow): OpenItems {
  const thread = row.thread_id;
  const key = decideKeyOf(row);
  useEffect(() => hold(thread, key), [thread, key]);
  return useSyncExternalStore(subscribe, () => {
    const read = reads.get(thread);
    return read?.key === key ? read.items : null;
  });
}

export function resetOpenItemsForTests() {
  reads.clear();
}
