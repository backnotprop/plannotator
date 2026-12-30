/**
 * Where an agent runs, on its icon's corner (Paper "Proposal · Cloud agents on boat and Conductor", "Agent mark ·
 * status and place"). Given a status mark as its child, the corner shows the status for 5 s, then the place for
 * 5 s, with a 200 ms fade; with none, the place alone, still. Reduced motion: both, still, the place on the top
 * corner. The alternation is a CSS animation (inbox.css, "Place badge"), paused off screen; a badge with nothing
 * to alternate is not watched.
 *
 * Put it inside the icon's positioned box: it covers that box, so a status mark placed from the box's corner sits
 * where it did. `label` is the place's words ("On boat"). `tip` wraps a hit area over the place's disc in the
 * host's tooltip, mounted on first use (the Inbox's RowTip); without it the badge takes no pointer. `--ib-place-bg`
 * and `--ib-place-ring` colour the disc (default: the card, no ring).
 */
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';

let offscreen: IntersectionObserver | null = null;
function watchOnScreen(el: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  offscreen ??= new IntersectionObserver((entries) => {
    for (const entry of entries) (entry.target as HTMLElement).toggleAttribute('data-place-off', !entry.isIntersecting);
  });
  offscreen.observe(el);
  return () => offscreen?.unobserve(el);
}

/** Tests only: the next badge makes its observer anew. */
export function resetPlaceBadgeOnScreenForTest(): void {
  offscreen?.disconnect();
  offscreen = null;
}

export function PlaceBadge({ place, label, children, tip }: { place: ReactNode; label: string; children?: ReactNode; tip?: (hit: ReactElement) => ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const alternates = children != null && children !== false;
  useEffect(() => {
    const el = ref.current;
    return el && alternates ? watchOnScreen(el) : undefined;
  }, [alternates]);
  return (
    <span ref={ref} className="ib-place" data-place-alt={alternates ? '' : undefined}>
      {alternates && <span className="ib-place-status">{children}</span>}
      <span className="ib-place-mark" role="img" aria-label={label}>
        {place}
      </span>
      {tip?.(<span className="ib-place-hit" />)}
    </span>
  );
}
