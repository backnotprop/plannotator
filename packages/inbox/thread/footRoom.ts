/**
 * The end of a thread and what stands around it: the last words stay above a foot that grows (the reply box, the
 * New-message composer), and the header's hairline (look.css) stands only while messages are scrolled under it.
 */
import { AT_END_PX, stillAtEnd } from '../seenOnSight';

export function markUnder(head: HTMLElement | null, body: HTMLElement): void {
  head?.toggleAttribute('data-under', body.scrollTop > 0);
}

/** Call it when `body` changed its height. `end`: where the messages ended at the last scroll (`endHere`). */
export function footFollower(body: HTMLElement, end: () => number | null): () => void {
  let tall = body.clientHeight;
  return () => {
    const less = tall - body.clientHeight;
    // `end` waits for a scroll: a thread that fitted never had one, and a box growing fast outruns it.
    const wroteAtEnd = body.scrollHeight - body.scrollTop - tall <= AT_END_PX && !!document.activeElement?.closest('.ib-pfoot');
    tall = body.clientHeight;
    // Writing in the thread itself, the field stays put.
    if (less > 0 && (wroteAtEnd || stillAtEnd(body, end())) && !body.contains(document.activeElement)) body.scrollTop += less;
  };
}
