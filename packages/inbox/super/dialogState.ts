/**
 * Which super thread dialog is open (super/SuperDialog.tsx): a new one, or one super thread's settings. Every way in
 * (the sidebar group's "+", a super thread's top line, a row's ⋯) opens it here; App mounts the one host.
 */
import { useSyncExternalStore } from 'react';

export type SuperDialogAsk = { kind: 'new' } | { kind: 'edit'; id: string; name?: string };

let ask: SuperDialogAsk | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const set = (next: SuperDialogAsk | null) => {
  ask = next;
  for (const listener of [...listeners]) listener();
};

export const openSuperDialog = (next: SuperDialogAsk): void => set(next);
export const closeSuperDialog = (): void => set(null);
export const useSuperDialogAsk = (): SuperDialogAsk | null => useSyncExternalStore(subscribe, () => ask, () => null);
