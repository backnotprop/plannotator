/** The pane's slot for an unsent new thread (thread/ThreadSlot.tsx): only a place for New message's form (draftThreads.ts). */
import { useLayoutEffect, useRef } from 'react';
import { takeSeat } from './draftThreads';

export function DraftThreadSlot({ draftId }: { draftId: string }) {
  const seat = useRef<HTMLElement>(null);
  useLayoutEffect(() => takeSeat(draftId, seat.current!), [draftId]);
  return <section ref={seat} className="ib-pane ib-dtpane" aria-label="New thread" data-draft-thread-pane={draftId} />;
}
