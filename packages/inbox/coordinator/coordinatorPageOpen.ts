/**
 * Which coordinator chat has its page open ("Instructions and setup", CoordinatorPage.tsx), by the chat's thread id.
 * Small and loaded with the window: the thread's "…" menu opens it before the coordinator's chunk may be in. It belongs
 * to that chat: another pane opening another thread leaves it; this chat's pane moving to another thread closes it.
 */
import { useSyncExternalStore } from 'react';

let pageOf: string | null = null;
const listeners = new Set<() => void>();
const set = (thread: string | null) => {
  if (pageOf === thread) return;
  pageOf = thread;
  for (const listener of listeners) listener();
};

/** Opens the page of this chat (its thread id). */
export const openCoordinatorPage = (thread: string) => set(thread);
/** Closes this chat's page; another chat's page stays. */
export const closeCoordinatorPage = (thread: string) => {
  if (pageOf === thread) set(null);
};
export const useCoordinatorPageOpen = (thread: string): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pageOf === thread,
    () => false,
  );

/**
 * After the page closes: focus on the chat's "…" (its header's menu), once the pane shows again; with `when`, only if
 * it still holds then (stopCoordinator.ts: only if focus was lost meanwhile).
 */
export function focusChatMore(thread: string, when?: () => boolean): void {
  requestAnimationFrame(() => {
    if (when && !when()) return;
    const more = document.querySelector<HTMLElement>(`section.ib-pane[data-thread-id="${CSS.escape(thread)}"]:not(.ib-co-page) [data-thread-more]`);
    more?.focus();
  });
}
