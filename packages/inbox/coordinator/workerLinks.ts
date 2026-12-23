import { createContext, useContext, useLayoutEffect, type RefObject } from 'react';
import type { WorkerTarget } from './CoordinatorScreen';

/** Only a coordinator's chat provides a tab opener. The window handles clicks in capture,
 * before React, so associate the opener with that particular pane, never the current route. */
type OpenWorker = (target: WorkerTarget) => boolean;
export const WorkerLinks = createContext<OpenWorker | null>(null);
const chats = new WeakMap<Element, OpenWorker>();

export function useWorkerLinks(pane: RefObject<HTMLElement | null>) {
  const open = useContext(WorkerLinks);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node || !open) return;
    chats.set(node, open);
    return () => { chats.delete(node); };
  }, [pane, open]);
}

/** Called only for an unmodified, in-place Inbox link. Files and other routes keep their own handling. */
export function openWorkerLink(link: HTMLAnchorElement): boolean {
  const pane = link.closest('[data-co-chat]');
  const open = pane && chats.get(pane);
  if (!open || !link.closest('.ib-body')) return false;
  const params = new URLSearchParams(link.hash.slice(1));
  const id = params.get('thread');
  if (!id) return false;
  for (const key of params.keys()) if (key !== 'thread' && key !== 'msg' && key !== 'mention') return false;
  return open({ id, messageId: params.get('msg') || undefined });
}
