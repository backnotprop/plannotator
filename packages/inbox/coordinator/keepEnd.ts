/**
 * A reader at the end of a coordinator's chat stays there while what is drawn settles: the first message's card when
 * its agents come in (54 px taller, ~1 s after the chat opens), a picture. WebKit also moved the view up 44 px with it,
 * so a person who had just gone to the end stood 98 px short of it. Only a scroll (the person's, a jump, the newest
 * button) puts the reader at the end, so a chat that opens at its top stays there. A message that arrives below them
 * keeps its own rule (seenOnSight.ts): one taller than a line leaves them where they are.
 * Nothing here runs on a keystroke in the reply box: it watches the feed's parts, not the foot.
 */
import { AT_END_PX } from '../seenOnSight';

export function keepEnd(body: HTMLElement): () => void {
  const near = () => body.scrollHeight - body.clientHeight - body.scrollTop <= AT_END_PX;
  let atEnd = false;
  /** Where the feed's parts end (not its room under the box): a scroll that comes with a new end is the browser's, made by the layout. */
  const partsEnd = () => {
    const last = body.lastElementChild;
    return last instanceof HTMLElement ? last.offsetTop + last.offsetHeight : 0;
  };
  let was = partsEnd();
  const stay = () => {
    was = partsEnd();
    if (!atEnd || body.clientHeight === 0 || body.style.overflowAnchor === 'none') return;
    const to = body.scrollHeight - body.clientHeight;
    if (Math.abs(body.scrollTop - to) > 0.5) body.scrollTop = to;
  };
  const look = () => {
    if (atEnd && partsEnd() !== was) return stay();
    atEnd = near();
  };
  const sizes = new ResizeObserver(stay);
  for (const el of body.children) sizes.observe(el);
  const parts = new MutationObserver((changes) => {
    let arrived = false;
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        sizes.observe(node);
        arrived ||= node.matches('[data-message-article]') || !!node.querySelector('[data-message-article]');
      }
    }
    // A message that arrives keeps its own rule; the chat's own parts drawn late (its first card) are settling.
    if (arrived) {
      atEnd &&= near();
      was = partsEnd();
    } else stay();
  });
  parts.observe(body, { childList: true });
  body.addEventListener('scroll', look, { passive: true });
  return () => {
    sizes.disconnect();
    parts.disconnect();
    body.removeEventListener('scroll', look);
  };
}
