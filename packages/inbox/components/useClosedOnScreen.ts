import { useState } from 'react';
import type { InboxQuestion } from '@plannotator/core/inbox-types';

/**
 * A card its agent closed starts as its question and answer. One that closes while it is on screen opens whole, no
 * shorter than the live card it takes the place of: what the person reads or presses under it must not jump.
 */
export function useClosedOnScreen(question: Pick<InboxQuestion, 'message_id' | 'key'>) {
  // The live card is still in the page while its successor first draws.
  const [height] = useState(() => {
    if (typeof document === 'undefined') return 0;
    const live = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(question.message_id)}"] .question-block[data-question-key="${CSS.escape(question.key)}"]:not([data-question-state], [data-question-folded])`);
    return live?.offsetHeight ?? 0;
  });
  const [open, setOpen] = useState(height > 0);
  return { open, setOpen, held: open && height > 0 ? { minHeight: height } : undefined };
}
