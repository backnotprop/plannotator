/**
 * The enlarged question (QuestionEnlarge.tsx): the card's pictures in a stage as tall as the window allows, their
 * names in a row under it (they move the stage, so they sit with it), the card in a column beside them (under them in
 * a narrow window): the question stays at its top, the foot at its bottom, the rest scrolls between. On a phone it is
 * a sheet over the whole screen: the picture on top, the choices under it, closed by a drag down on its head, as the
 * other sheets are (sheetDrag.ts). With no picture to see (`data-words`) it is a column as tall as its words, larger.
 *
 * Motion (enlarge.css): opened by a press, the panel grows from the part of the card on screen (260 ms) and settles
 * back into it on Close (200 ms), by `transform` and `opacity` alone, as transitions, so a Close in the middle of the
 * way in turns round from where it is. Opened by the keyboard it is there at once. Reduced motion: a fade.
 *
 * Keys: Escape lets go of a field first, then closes (the picture viewer and a menu over the dialog keep theirs).
 * ArrowLeft and ArrowRight step the pictures, as they do in the picture viewer, unless a field or a choice has them.
 * Focus goes to the dialog, stays in it, and comes back to the card's Enlarge; a card replaced meanwhile, to the new one's.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { QuestionSeenStage } from '@plannotator/ui/components/blocks/QuestionSeen';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { dragCloses } from '../../components/sheetDrag';
import { Icon } from '../../icons';
import { PHONE_QUERY } from '../../phone';
import { growTransform, visibleBox } from './grow';
import { QuestionEnlarged } from './QuestionEnlarge';

/** The way out, ms (enlarge.css's transitions; a phone's sheet takes the longer one). */
const OUT_MS = 200;
const SHEET_OUT_MS = 260;
const ABOVE = '[data-image-lightbox], [role="menu"], [role="listbox"]';
/** What uses the arrow keys itself. */
const ARROWS = 'input, textarea, select, video, [contenteditable], [role="slider"]';
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), video[controls], [tabindex]:not([tabindex="-1"])';

export interface EnlargeDialogProps {
  /** The question, the dialog's name. */
  name: string;
  /** The card's Enlarge: where the dialog grows from, and where focus returns. */
  from: HTMLElement;
  /** Opened by the keyboard: no motion. */
  keyboard: boolean;
  onClosed: () => void;
  /** The card, drawn again; `leave` closes the dialog at once (what it opened is elsewhere in the window). */
  children: (leave: () => void) => ReactNode;
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const onPhone = () => typeof matchMedia === 'function' && matchMedia(PHONE_QUERY).matches;

/** A card by its question and message (`<message>/<key>`; a file's card has no message), never the dialog's own. */
const cardOf = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('fieldset[data-question-key]')].find((el) => !el.closest('[data-question-enlarged]') && cardId(el) === id);
const cardId = (el: HTMLElement) => `${el.closest('[data-message-id]')?.getAttribute('data-message-id') ?? ''}/${el.dataset.questionKey}`;
/** Decide is a modal dialog, over everything outside it: from its card, the enlarged one is drawn inside it. */
const hostOf = (from: HTMLElement) => from.closest<HTMLElement>('dialog[data-decision-mode]') ?? from.closest<HTMLElement>('.pn-inbox') ?? document.body;

export function EnlargeDialog({ name, from, keyboard, onClosed, children }: EnlargeDialogProps) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const card = () => from.closest('fieldset') ?? from;
  // The picture the card shows now comes up first.
  const at = useMemo(() => [...card().querySelectorAll('[data-question-seen-pick]')].findIndex((pick) => pick.getAttribute('aria-current') === 'true'), []);
  const [words] = useState(() => !card().querySelector('[data-question-seen-frame], [data-question-tiles]'));
  const [asked] = useState(() => cardId(card()));
  const [host] = useState(() => hostOf(from));
  const closing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** The panel drawn over the part of the card on screen; false when a fade is all there is (a sheet, no card in view, reduced motion). */
  const overCard = () => {
    const el = panel.current;
    if (!el || keyboard || still() || onPhone()) return false;
    const box = from.isConnected ? visibleBox(card()) : null;
    if (!box) return false;
    const was = el.style.transform;
    el.style.transform = 'none';
    const to = el.getBoundingClientRect();
    el.style.transform = was;
    el.style.transform = growTransform(box, to);
    return true;
  };

  const seen = useMemo(() => (stage && list ? { el: stage, list, at: at >= 0 ? at : undefined } : null), [stage, list, at]);
  // Once the card is in: a panel as tall as its words has its size only then.
  const drawn = seen !== null;
  useLayoutEffect(() => {
    if (!drawn) return;
    const el = panel.current!;
    el.style.transition = 'none';
    overCard();
    void el.offsetWidth;
    el.style.transition = '';
    el.style.transform = '';
    root.current!.setAttribute('data-shown', '');
    el.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn]);

  const finish = useCallback(() => {
    clearTimeout(timer.current);
    onClosed();
  }, [onClosed]);
  const backToCard = () => {
    if (from.isConnected) return from.focus({ preventScroll: true });
    const old = cardOf(asked);
    const now = (old?.dataset.replacedBy && cardOf(old.dataset.replacedBy)) || old;
    (now?.querySelector<HTMLElement>('[data-question-enlarge]') ?? now)?.focus({ preventScroll: true });
  };
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const wrap = root.current;
    wrap?.removeAttribute('data-shown');
    wrap?.setAttribute('data-closing', '');
    backToCard();
    if (keyboard || !wrap) return finish();
    overCard();
    timer.current = setTimeout(finish, onPhone() ? SHEET_OUT_MS : OUT_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finish, keyboard]);
  /** What the card opened is elsewhere in the window: gone at once, focus left to it. */
  const leave = useCallback(() => {
    closing.current = true;
    finish();
  }, [finish]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const wrap = root.current;
      if (!wrap || closing.current || event.defaultPrevented || isImeCompositionKey(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === 'Escape') {
        if (document.querySelector('[data-image-lightbox]') || target?.closest(ABOVE)) return;
        event.preventDefault();
        event.stopPropagation();
        const field = target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === 'text');
        if (field && wrap.contains(target)) panel.current?.focus({ preventScroll: true });
        else close();
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (!target || !wrap.contains(target) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (document.querySelector('[data-image-lightbox]') || target.closest(`${ABOVE}, ${ARROWS}`)) return;
        const picks = [...wrap.querySelectorAll<HTMLElement>('[data-question-seen-pick]')];
        const next = picks[picks.findIndex((pick) => pick.getAttribute('aria-current') === 'true') + (event.key === 'ArrowRight' ? 1 : -1)];
        if (!next || picks.length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        next.click();
        next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        return;
      }
      if (event.key !== 'Tab' || !target || !wrap.contains(target)) return;
      const stops = [...wrap.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!first || !last) return event.preventDefault();
      const edge = event.shiftKey ? target === first || target === panel.current : target === last;
      if (!edge) return;
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    };
    const focusIn = (event: FocusEvent) => {
      const wrap = root.current;
      const target = event.target;
      if (!wrap || closing.current || !(target instanceof Element) || wrap.contains(target) || target.closest(`${ABOVE}, [role="dialog"], [role="tooltip"]`)) return;
      panel.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', key, true);
    document.addEventListener('focusin', focusIn);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', focusIn);
    };
  }, [close]);

  // A phone's sheet: a drag down on its head moves it with the finger; far enough, or a flick, closes it.
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const onDown = (event: ReactPointerEvent) => {
    drag.current = { y: event.clientY, t: event.timeStamp, dy: 0 };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };
  const onMove = (event: ReactPointerEvent) => {
    const el = panel.current;
    if (!drag.current || !el) return;
    drag.current.dy = Math.max(0, event.clientY - drag.current.y);
    el.style.transition = 'none';
    el.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const onUp = (event: ReactPointerEvent) => {
    const d = drag.current;
    const el = panel.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = '';
    el.style.transform = '';
    if (dragCloses(d.dy, event.timeStamp - d.t, el.offsetHeight || 400)) close();
  };

  // The names' row (enlarge.css): a side fades only while it has more to scroll to, and the current name stays in view.
  useEffect(() => {
    if (!list) return;
    const row = () => list.querySelector<HTMLElement>('[data-question-seen-list]');
    const sync = () => {
      const el = row();
      const from = el ? Math.abs(el.scrollLeft) : 0;
      const start = from > 1 ? '32px' : '0px';
      const end = el && from + el.clientWidth < el.scrollWidth - 1 ? '32px' : '0px';
      const rtl = !!el && getComputedStyle(el).direction === 'rtl';
      list.style.setProperty('--qx-more-l', rtl ? end : start);
      list.style.setProperty('--qx-more-r', rtl ? start : end);
    };
    let drawn = false;
    const changed = new MutationObserver((records) => {
      const el = row();
      // Only a step moves the row (and its first draw): a row the person scrolled is left where they put it.
      if (el && (!drawn || records.some((record) => record.type === 'attributes'))) el.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      drawn = !!el;
      sync();
    });
    changed.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
    sized?.observe(list);
    list.addEventListener('scroll', sync, { capture: true, passive: true });
    sync();
    return () => {
      changed.disconnect();
      sized?.disconnect();
      list.removeEventListener('scroll', sync, true);
    };
  }, [list]);

  // `data-stage="none"` keys the stage-less layout (enlarge.css); a `:has(> .ib-qx-stage:empty)` there restyled the page on every key (hasInvalidation.test.ts).
  useLayoutEffect(() => {
    if (!stage) return;
    const sync = () => {
      if (stage.hasChildNodes()) delete root.current!.dataset.stage;
      else root.current!.dataset.stage = 'none';
    };
    const filled = new MutationObserver(sync);
    filled.observe(stage, { childList: true });
    sync();
    return () => filled.disconnect();
  }, [stage]);

  return createPortal(
    <div ref={root} className="ib-qx" data-question-enlarged="" data-words={words ? '' : undefined} data-instant={keyboard ? '' : undefined}>
      <div className="ib-qx-scrim" aria-hidden="true" onClick={close} />
      <div ref={panel} className="ib-qx-panel" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <div className="ib-qx-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <span className="ib-sheet-grab" aria-hidden="true" />
        </div>
        <div className="ib-qx-in">
          <div className="ib-qx-left">
            <div className="ib-qx-stage" ref={setStage} />
            <div className="ib-qx-list" ref={setList} />
          </div>
          <div className="ib-qx-side">
            {seen && (
              <QuestionSeenStage.Provider value={seen}>
                <QuestionEnlarged.Provider value>{children(leave)}</QuestionEnlarged.Provider>
              </QuestionSeenStage.Provider>
            )}
          </div>
        </div>
        <button type="button" className="ib-qx-close" aria-label="Close" onClick={close} data-question-enlarged-close="">
          <Icon name="x" size={16} />
        </button>
      </div>
    </div>,
    host,
  );
}
