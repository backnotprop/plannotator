/**
 * A card's explanation, drawn whole; a long one folds to its first lines, its arrow at the right end. With a picture or
 * a diagram in it, the box is its folded height from the first frame, so nothing arriving later moves the choices.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../icons';

/**
 * Taller than this folds: less where the card says enough of its own, so a long opening never buries its choices; more
 * on a tall window, where a picture and the table under it both fit above the choices.
 */
const FOLD_PX = 300;
const FOLD_PX_TALL = 640;
const FOLD_PX_BESIDE_CONTEXT = 140;

export function FoldedProse({ hold, cardHasContext, children }: { hold: boolean; cardHasContext: boolean; children: ReactNode }) {
  // Read once, so the box keeps its size while the card is up.
  const [tall] = useState(() => Math.max(FOLD_PX, Math.min(FOLD_PX_TALL, window.innerHeight - 560)));
  const fold = cardHasContext ? FOLD_PX_BESIDE_CONTEXT : tall;
  const inner = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setLong(el.offsetHeight > fold + 40);
    measure();
    // Pictures and diagrams arrive after the words.
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [fold]);
  return (
    <div className="ib-dm-prose" data-decision-prose="" data-folded={long && !open ? '' : undefined} data-hold={hold && !open ? '' : undefined} style={{ '--ib-prose-fold': fold + 'px' } as CSSProperties}>
      <div className="ib-dm-prose-clip">
        <div ref={inner}>{children}</div>
      </div>
      {long && (
        <button type="button" className="ib-dm-prose-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span>{open ? 'Show less' : 'Show all'}</span>
          <Icon name="chevD" size={14} />
        </button>
      )}
    </div>
  );
}
