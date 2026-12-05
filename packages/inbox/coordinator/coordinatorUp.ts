/**
 * Which coordinator chats have their presence gone up out of view (docs/agent-guides/inbox-coordinator.md): its name
 * line scrolled up past the pane's header, so the header carries the face and name instead (CoordinatorPresence.tsx
 * `CoordinatorHead`). Kept here, in the window's main bundle, so the screen (CoordinatorScreen.tsx) can tell the pane
 * its header changed and a phone's header gives way again (headFit.ts). Tiny: a set and its listeners, nothing read.
 */
import { useSyncExternalStore } from 'react';

const upChats = new Set<string>();
const listeners = new Set<() => void>();

export function setCoordinatorUp(chat: string, up: boolean): void {
  if (upChats.has(chat) === up) return;
  if (up) upChats.add(chat);
  else upChats.delete(chat);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const subscribeNone = () => () => {};

/** Whether this chat's presence has gone up. `on` false (not a coordinator's chat): no subscription, always false. */
export function useCoordinatorUp(chat: string, on = true): boolean {
  return useSyncExternalStore(on ? subscribe : subscribeNone, () => on && upChats.has(chat), () => false);
}
