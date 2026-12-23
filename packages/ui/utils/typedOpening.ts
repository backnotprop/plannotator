import { useRef } from 'react';
import { flushSync } from 'react-dom';

let letters: string | null = null;

/** Opens a comment box whose `initialText` is what the person typed, or adds to it, within the key press. */
export function openTyped(typed: string, open: () => void): void {
  letters = typed;
  try {
    flushSync(open);
  } finally {
    letters = null;
  }
}

/**
 * How many letters of a box's `initialText` the person typed to open it. A saved comment or a suggestion counts none:
 * a draft replaces those, and what is typed goes after the draft.
 */
export function useTypedLength(draftKey: string | undefined, initialText: string | undefined): number {
  const opened = useRef<{ draftKey?: string; initialText?: string; typed: number } | null>(null);
  if (opened.current?.draftKey !== draftKey || opened.current?.initialText !== initialText || !opened.current) {
    opened.current = { draftKey, initialText, typed: letters !== null && letters === initialText ? letters.length : 0 };
  }
  return opened.current.typed;
}
