/**
 * "Switch agent…" pressed away from the coordinator's page (the chat's "…", the line that says it is not running): the
 * page opens with its Agent menu open (CoordinatorAgent.tsx). Small and loaded with the window: the "…" menu draws
 * before the coordinator's chunk may be in.
 */
import { useSyncExternalStore } from 'react';
import { openCoordinatorPage } from './coordinatorPageOpen';

export const SWITCH_AGENT = 'Switch agent…';

let asked: string | null = null;
const listeners = new Set<() => void>();
const set = (chat: string | null) => {
  if (asked === chat) return;
  asked = chat;
  for (const listener of listeners) listener();
};

/** Opens this chat's page with its Agent menu open. */
export function openAgentMenu(chat: string): void {
  openCoordinatorPage(chat);
  set(chat);
}
/** The page opened its menu: asked for once. */
export const agentMenuOpened = (): void => set(null);
export const useAgentMenuAsked = (chat: string): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked === chat,
    () => false,
  );
