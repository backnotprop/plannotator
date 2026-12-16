/**
 * Which super thread dialog is open (super/SuperDialog.tsx): a new one, or one super thread's settings. Every way in
 * (the sidebar group's "+", a super thread's top line, a row's ⋯) opens it here; App mounts the one host.
 *
 * A new one is made on `machine` (null: this computer; the dialog's "Runs on" pick, superWhere.ts), and a saved one's
 * settings are its own computer's: every source the dialog reads and every write it sends go there.
 */
import { useSyncExternalStore } from 'react';
import { machineOf } from '../inboxUrl';

export type SuperDialogAsk = { kind: 'new'; machine?: string | null } | { kind: 'edit'; id: string; name?: string };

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

/** The computer the open dialog is about: the new one's pick, or the saved one's own computer (null: this one). */
export const superDialogMachine = (): string | null => (ask?.kind === 'new' ? (ask.machine ?? null) : ask?.kind === 'edit' ? machineOf(ask.id) : null);
export const useSuperDialogMachine = (): string | null => useSyncExternalStore(subscribe, superDialogMachine, () => null);
/** The new dialog's "Runs on" pick. */
export const setNewSuperMachine = (machine: string | null): void => {
  if (ask?.kind === 'new') set({ kind: 'new', machine });
};
