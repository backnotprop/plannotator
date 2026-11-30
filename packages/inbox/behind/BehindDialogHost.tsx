import { useEffect, useSyncExternalStore } from 'react';
import type { BehindAnswer } from './behindApi';
import { BehindDialog } from './BehindDialog';

/**
 * Fallen behind's dialog, drawn by the window outside the sidebar (App renders `BehindDialogHost`), as System's setup
 * dialog is (system/opener.ts): the pill asks for it, and on a phone the sidebar's sheet closes as it opens, as for
 * every other dialog opened from the sheet, so the dialog sits over the list. The sheet's contents, the pill among
 * them, unmount when it closes; the dialog does not go with them.
 */
interface BehindDialogState {
  answer: BehindAnswer;
  /** The pill's list, kept in step with each press (a no-op once the pill is gone). */
  onAnswer: (next: BehindAnswer) => void;
  onOpenThread: (thread: string) => void;
}

let current: BehindDialogState | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function openBehindDialog(state: BehindDialogState): void {
  current = state;
  changed();
}

export function closeBehindDialog(): void {
  if (!current) return;
  current = null;
  changed();
}

/** The pill's list moved while the dialog is open (its own reads): the dialog draws it. */
export function behindDialogAnswer(answer: BehindAnswer): void {
  if (!current || current.answer === answer) return;
  current = { ...current, answer };
  changed();
}

export const useBehindDialogOpen = (): boolean => useSyncExternalStore(subscribe, () => current !== null, () => false);

export function BehindDialogHost() {
  const state = useSyncExternalStore(subscribe, () => current, () => null);
  const empty = !state || state.answer.rows.length === 0;
  // The dialog stays open while its rows change, and closes once none is left.
  useEffect(() => {
    if (empty) closeBehindDialog();
  }, [empty]);
  if (!state || empty) return null;
  return (
    <BehindDialog
      answer={state.answer}
      onAnswer={(next) => {
        behindDialogAnswer(next);
        state.onAnswer(next);
      }}
      onClose={closeBehindDialog}
      onOpenThread={(thread) => {
        closeBehindDialog();
        state.onOpenThread(thread);
      }}
    />
  );
}
