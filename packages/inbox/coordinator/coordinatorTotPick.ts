/**
 * "Change Tot…" pressed in a coordinator chat's "…" menu: its Tot picker opens (TotPicker.tsx). Small and loaded with
 * the window: the "…" menu draws before the coordinator's chunk may be in.
 */
import { useSyncExternalStore } from 'react';

export const CHANGE_TOT = 'Change Tot…';

let asked: string | null = null;
const listeners = new Set<() => void>();
const set = (chat: string | null) => {
  if (asked === chat) return;
  asked = chat;
  for (const listener of listeners) listener();
};

/** Opens this chat's Tot picker. */
export const openTotPicker = (chat: string): void => set(chat);
/** Closes it (a pick, Escape, or Close). */
export const closeTotPicker = (): void => set(null);
export const useTotPickerOpen = (chat: string): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked === chat,
    () => false,
  );
