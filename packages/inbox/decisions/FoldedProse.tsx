/**
 * A card's explanation, drawn whole; a long one folds to its first lines, its arrow at the right end. Its height is
 * final at the first frame, so the choices under it never move: pictures hold their recorded size from the start, and
 * anything that sizes itself late (a diagram, a page, a picture with no recorded size) has a box of a set height
 * (`DrawBox`, and the rules beside `.ib-dm-draw` in inbox.css).
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../icons';

/**
 * Taller than this folds: less where the card says enough of its own, so a long opening never buries its choices; more
 * on a tall window, where a picture and the table under it both fit above the choices.
 */
const FOLD_PX = 300;
const FOLD_PX_TALL = 640;
const FOLD_PX_BESIDE_CONTEXT = 140;

/** The Decide page, short of room, folds its words to a few lines before any picture gets smaller than it reads. */
export const DecideTight = createContext(false);

/** Opens the whole explanation, a tall diagram's included. */
const OpenProse = createContext<() => void>(() => {});

/** What the diagram's canvas takes unless the diagram is taller. */
const CANVAS_PX = 260;

/**
 * A diagram, page or drawing, in a box of a set height before it draws. A diagram taller than the box is drawn at its
 * own size with its top showing, never shrunk to fit; "Show all" lies over the box, so nothing moves until it is pressed.
 */
export function DrawBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const openProse = useContext(OpenProse);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const canvas = el.querySelector<HTMLElement>('[data-diagram-inline]');
      // The drawing is the largest picture in the canvas; its buttons have small ones.
      const view = [...(canvas?.querySelectorAll('svg') ?? [])].map((svg) => svg.viewBox?.baseVal)
        .filter((v): v is DOMRect => !!v && v.width > 48).sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!canvas || !view) return;
      setHeight(Math.round(view.height * Math.min(1, canvas.clientWidth / view.width)) + 48);
    };
    measure();
    const drawn = new MutationObserver(measure);
    drawn.observe(el, { childList: true, subtree: true });
    const sized = new ResizeObserver(measure);
    sized.observe(el);
    return () => { drawn.disconnect(); sized.disconnect(); };
  }, []);
  const tall = height > CANVAS_PX + 40;
  return (
    <div className="ib-dm-drawwrap">
      <div ref={box} className="ib-dm-draw" data-tall={tall ? '' : undefined} style={tall ? ({ '--ib-draw-h': height + 'px' } as CSSProperties) : undefined}>
        {children}
      </div>
      {tall && (
        <button type="button" className="ib-dm-prose-more ib-dm-draw-more" aria-expanded={false} onClick={openProse}>
          <span>Show all</span>
          <Icon name="chevD" size={14} />
        </button>
      )}
    </div>
  );
}

export function FoldedProse({ cardHasContext, children }: { cardHasContext: boolean; children: ReactNode }) {
  // Read once, so the box keeps its size while the card is up.
  // The Decide page fits its window: its words fold to a few lines.
  const [tall] = useState(() => document.querySelector('.ib-decide') ? Math.max(96, Math.min(180, Math.round(window.innerHeight * 0.17))) : Math.max(FOLD_PX, Math.min(FOLD_PX_TALL, window.innerHeight - 560)));
  const inner = useRef<HTMLDivElement>(null);
  // A diagram needs its canvas's height to draw at all; a clipped one is an empty box.
  const [drawing, setDrawing] = useState(false);
  const tight = useContext(DecideTight);
  const fold = drawing ? Math.max(tall, CANVAS_PX + 90) : tight ? 72 : cardHasContext ? FOLD_PX_BESIDE_CONTEXT : tall;
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    // Before the first paint, and again if the window's width rewraps the words.
    const measure = () => { setDrawing(!!el.querySelector('.ib-dm-draw')); setLong(el.offsetHeight > fold + 40); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [fold]);
  return (
    <div className="ib-dm-prose" data-decision-prose="" data-open={open ? '' : undefined} data-folded={long && !open ? '' : undefined} style={{ '--ib-prose-fold': fold + 'px' } as CSSProperties}>
      <div className="ib-dm-prose-clip">
        <div ref={inner}><OpenProse.Provider value={() => setOpen(true)}>{children}</OpenProse.Provider></div>
      </div>
      {(long || open) && (
        <button type="button" className="ib-dm-prose-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span>{open ? 'Show less' : 'Show all'}</span>
          <Icon name="chevD" size={14} />
        </button>
      )}
    </div>
  );
}
