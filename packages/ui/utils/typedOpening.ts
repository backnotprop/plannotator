import { useRef } from 'react';
import { flushSync } from 'react-dom';

/** One typed opening of a comment box. More letters of the same opening come as a new object with the same `id`. */
export interface TypedOpening {
  id: number;
  letters: string;
  /** Typed in an annotated HTML page's frame: a draft is saved when you type in the box. */
  inFrame: boolean;
}

let lastId = 0;
let now: (TypedOpening & { anchor: HTMLElement | null }) | null = null;

/** The opening under way: only inside `openTyped`'s `open`. */
export const openingId = (): number => now?.id ?? 0;

/** Opens a comment box on `anchor` with what the person typed as its `initialText`, within the key press. `more`: the opening these letters belong to. */
export function openTyped(letters: string, anchor: HTMLElement | null, open: () => void, { inFrame = false, more }: { inFrame?: boolean; more?: number } = {}): void {
  now = { id: more ?? ++lastId, letters, inFrame, anchor };
  try {
    flushSync(open);
  } finally {
    now = null;
  }
}

/** How this box was opened by typing; null for a button, a saved comment or a suggestion. */
export function useTypedOpening(anchor: HTMLElement | null | undefined, initialText: string | undefined): TypedOpening | null {
  const mounted = useRef(false);
  const opened = useRef<TypedOpening | null>(null);
  // Another box still open draws in the same pass: only the one on this opening's element takes it.
  if (now && now.letters === initialText && (!mounted.current || now.anchor === anchor)) opened.current = now;
  else if (opened.current && opened.current.letters !== initialText) opened.current = null;
  mounted.current = true;
  return opened.current;
}
