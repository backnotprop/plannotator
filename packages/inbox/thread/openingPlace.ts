import { useLayoutEffect, useRef, type RefObject } from 'react';
import { landingTop, latestInViewTop } from '../threadPlace';
import type { FoldState } from './helpers';

/** Land just once, after the opening fold. A later batch of earlier messages must not re-land the thread. */
export function useOpeningPlace(bodyRef: RefObject<HTMLElement | null>, threadId: string, fold: FoldState | null, phone: boolean) {
  const landed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (fold?.threadId !== threadId || landed.current === threadId) return;
    landed.current = threadId;
    const body = bodyRef.current;
    if (!body) return;
    const divider = body.querySelector<HTMLElement>('[data-new-divider], [data-snooze-back-line]');
    const previous = divider?.previousElementSibling as HTMLElement | null | undefined;
    // Keep the last read line in view only if the back line still fits below it.
    const above = previous && (!divider!.hasAttribute('data-snooze-back-line') || previous.offsetHeight + divider!.offsetHeight + 12 <= body.clientHeight) ? previous : null;
    body.scrollTop = divider ? Math.max(0, above ? landingTop(above, phone) : divider.offsetTop - 6) : latestInViewTop(body, phone);
  }, [fold, threadId, phone]);
}
