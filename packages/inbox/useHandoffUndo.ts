import { useCallback, useRef, useState, type SetStateAction } from 'react';
import { inboxApi } from './api';
import { useHeldWrite, type HeldScope } from './components/heldWrite';

/**
 * Take a hand-off back inside its Undo window (the toast's Undo, or the line's): the reply goes as an Ask. Held for
 * the thread's linked computer, it is a status in the error's place, Undo kept busy, and taken back once that
 * computer took it.
 */
export function useHandoffUndo(changed: () => Promise<void>, announce: (text: string) => void, scope: HeldScope) {
  const [state, setState] = useState<{ id: string; busy: boolean; error: string | null } | null>(null);
  const setLine = useCallback((next: SetStateAction<string | null>) => setState((s) => (s ? { ...s, error: typeof next === 'function' ? next(s.error) : next } : s)), []);
  const held = useHeldWrite(setLine, scope);
  // The toast's Undo (and its key) stays pressable while the line's is busy: one take-back at a time.
  const going = useRef(false);
  going.current = !!state?.busy || held.waiting;
  const done = async () => {
    setState(null);
    announce('Hand-off taken back: your reply goes as an Ask, and the thread stays where it was.');
    await changed();
  };
  const undo = async (id: string) => {
    if (going.current) return;
    going.current = true;
    setState({ id, busy: true, error: null });
    try {
      await inboxApi.undoHandoff(id);
      await done();
    } catch (cause) {
      setState({ id, busy: false, error: null });
      held.say(cause, 'The hand-off was not taken back. Try again.', { delivered: () => void done() });
      await changed();
    }
  };
  return { state, undo, held };
}
