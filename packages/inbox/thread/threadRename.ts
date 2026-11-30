/**
 * Which thread's bar shows its name as a field (Rename… in the thread's ⋯ menu or its row's menu). One at a time, for
 * the whole window: the menus that ask (CopyMenus.tsx, RowMenu.tsx) and the bar that draws the field
 * (thread/ThreadBarTitle.tsx) are far apart, so the ask is kept here rather than passed down through the thread pane.
 * The thread's ⋯ menu also says where a refused save's toast goes (`useThreadRenameHost`), whichever menu asked.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { InboxToastModel } from '../components/Toast';

/** The open thread's pane: where a refused save's toast goes, and what to do once the name is saved. */
export interface ThreadRenameHost {
  onToast?: (toast: Omit<InboxToastModel, 'id'>) => void;
  onSaved?: () => void;
}

let asked: string | null = null;
const listeners = new Set<() => void>();
const hosts = new Map<string, { readonly current: ThreadRenameHost }>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** Rename… picked: the thread's bar shows its name as a field (once the thread is open, if it is not yet). */
export function startThreadRename(threadId: string): void {
  asked = threadId;
  changed();
}

/** The field closed (saved, cancelled, or left). */
export function endThreadRename(threadId: string): void {
  if (asked !== threadId) return;
  asked = null;
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether this thread's bar shows its name as a field. */
export function useThreadRenaming(threadId: string): boolean {
  const snapshot = () => asked === threadId;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The thread pane's host for its rename, kept current while the pane shows the thread. */
export function useThreadRenameHost(threadId: string, host: ThreadRenameHost): void {
  const latest = useRef(host);
  latest.current = host;
  useEffect(() => {
    hosts.set(threadId, latest);
    return () => {
      if (hosts.get(threadId) === latest) hosts.delete(threadId);
    };
  }, [threadId]);
}

/** The host of the pane showing this thread, or none. */
export function threadRenameHost(threadId: string): ThreadRenameHost {
  return hosts.get(threadId)?.current ?? {};
}
