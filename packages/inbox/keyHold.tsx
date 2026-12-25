import { useLayoutEffect, useRef } from 'react';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

let heldKeys = '';

/** What was typed while the part was on its way (Enter as a line break). For the part's first layout effect: gone once that commit is over. */
export function takeHeldKeys(): string {
  const keys = heldKeys;
  heldKeys = '';
  return keys;
}

/**
 * The keyboard of a part that opens on a field, until the part is in: a real field nobody sees, so letters, Backspace
 * and an input method work as they will in the part, and no letter is a shortcut (guards.ts `isEditableTarget`).
 */
export function KeyHold({ label, onEscape, onComposing }: { label: string; onEscape: () => void; onComposing: (on: boolean) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = ref.current!;
    field.focus({ preventScroll: true });
    return () => {
      onComposing(false);
      heldKeys = field.value;
      queueMicrotask(takeHeldKeys);
    };
  }, [onComposing]);
  return (
    <textarea
      ref={ref}
      aria-label={label}
      data-key-hold=""
      tabIndex={-1}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      style={{ position: 'fixed', top: '20vh', left: '50%', width: 1, height: 1, padding: 0, border: 0, opacity: 0, resize: 'none', pointerEvents: 'none' }}
      onCompositionStart={() => onComposing(true)}
      onCompositionEnd={() => onComposing(false)}
      onBlur={() => onComposing(false)}
      onKeyDown={(event) => {
        if (isImeCompositionKey(event)) return;
        if (event.key === 'Tab') event.preventDefault();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
    />
  );
}
