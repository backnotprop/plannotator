/**
 * A reader at the end of a coordinator's chat stays there while what is drawn settles: the first message's card when
 * its agents come in (54 px taller, ~1 s after the chat opens), a picture. WebKit also moved the view up 44 px with it,
 * so a person who had just gone to the end stood 98 px short of it. Only a scroll (the person's, a jump, the newest
 * button) puts the reader at the end, so a chat that opens at its top stays there. A message that arrives below them
 * keeps its own rule (seenOnSight.ts): a part that comes in taller than a line leaves them where they are.
 * Nothing here runs on a keystroke in the reply box: it watches the feed's parts, not the foot.
 */
import { AT_END_PX } from '../seenOnSight';

export function keepEnd(body: HTMLElement): () => void {
  const near = () => body.scrollHeight - body.clientHeight - body.scrollTop <= AT_END_PX;
  let atEnd = false;
  /** The feed's height at the last look: a scroll that comes with a new one is the browser's, made by the layout. */
  let height = body.scrollHeight;
  const stay = () => {
    height = body.scrollHeight;
    if (!atEnd || body.clientHeight === 0 || body.style.overflowAnchor === 'none') return;
    const to = height - body.clientHeight;
    if (Math.abs(body.scrollTop - to) > 0.5) body.scrollTop = to;
  };
  const look = () => {
    if (body.scrollHeight !== height && atEnd) return stay();
    height = body.scrollHeight;
    atEnd = near();
  };
  const sizes = new ResizeObserver(stay);
  for (const el of body.children) sizes.observe(el);
  const parts = new MutationObserver((changes) => {
    for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element) sizes.observe(node);
    atEnd &&= near();
    height = body.scrollHeight;
  });
  parts.observe(body, { childList: true });
  body.addEventListener('scroll', look, { passive: true });
  return () => {
    sizes.disconnect();
    parts.disconnect();
    body.removeEventListener('scroll', look);
  };
}
