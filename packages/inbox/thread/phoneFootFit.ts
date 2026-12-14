/**
 * A phone's closed thread foot on one line when the session that asked has ended (no stacked button rows): Reply,
 * the open questions, then Send to another session and Archive (parts/EndedActions.tsx). Until 2026-12-08 a
 * phone gave that pair a line of its own under the row, two rows of buttons. Now the row gives way, one step at a
 * time, until its buttons share one line (the first way that fits, with the step line's words whole, is kept; else
 * the first whose buttons fit; none does: the last):
 *   short    "2 open questions" → "2 open" (as the button shortens itself on any foot, footFit.ts)
 *   count    → "2", the question icon and the count
 *   archive  Archive leaves the foot: the thread's ⋯ sheet holds it on a phone (approval "inbox-thread-header")
 *   tight    the buttons' side padding and the gaps get smaller (the computer's foot's `tight`, inbox.css)
 *   send     "Send to another session" → "Send to…"; its name stays whole (hidden text)
 *   nosend   Send to another session leaves the foot: Reply opens the box with the recipient pill, and a draft's
 *            Send asks who takes the reply, so nothing is out of reach
 * The steps are `data-fit` tokens on the row (inbox.css); the open questions' form goes to the button as `rowForm`.
 * Heights never change, so every button keeps its 44 px.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { drawOpenQuestionsForm, laidOutChildren, markFootWraps, onOneRow, type OpenQuestionsLabelForm } from '../footFit';

export type PhoneFootStep = 'short' | 'count' | 'archive' | 'tight' | 'send' | 'nosend';

export const PHONE_FOOT_STEPS: readonly PhoneFootStep[] = ['short', 'count', 'archive', 'tight', 'send', 'nosend'];

/** One way to draw the row: its `data-fit` tokens ("" for none) and the open questions' form. */
export interface PhoneFootFit {
  tokens: string;
  form: OpenQuestionsLabelForm;
}

/** The way at a level: the first `level` steps taken. */
export function phoneFootFitAt(level: number): PhoneFootFit {
  const steps = PHONE_FOOT_STEPS.slice(0, Math.max(0, level));
  const form: OpenQuestionsLabelForm = steps.includes('count') ? 'count' : steps.includes('short') ? 'short' : 'full';
  return { tokens: steps.filter((step) => step !== 'short' && step !== 'count').join(' '), form };
}

/** The boxes that must share the line: the row's buttons, and the ended pair's own buttons (it is one flex item). */
function lineBoxes(buttons: Element): DOMRect[] {
  return laidOutChildren(buttons)
    .flatMap((el) => (el.hasAttribute('data-foot-ended') ? laidOutChildren(el) : [el]))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0);
}

/**
 * Tries each way on the page itself (before paint: a layout effect) and leaves the row drawn the first way whose
 * buttons sit on one line, inside the row. Null where there is no layout (a test DOM, a hidden pane).
 */
export function fitPhoneFootRow(row: HTMLElement): PhoneFootFit | null {
  const buttons = row.querySelector<HTMLElement>('[data-foot-buttons]');
  const width = buttons?.getBoundingClientRect();
  if (!buttons || !width || width.width <= 0) return null;
  const oq = buttons.querySelector<HTMLElement>('[data-open-questions]');
  const draw = (level: number) => {
    const fit = phoneFootFitAt(level);
    if (fit.tokens) row.setAttribute('data-fit', fit.tokens);
    else row.removeAttribute('data-fit');
    if (oq) drawOpenQuestionsForm(oq, { form: fit.form, tight: false });
    return fit;
  };
  let first = -1;
  let kept = -1;
  for (let level = 0; level <= PHONE_FOOT_STEPS.length && kept < 0; level++) {
    draw(level);
    const boxes = lineBoxes(buttons);
    if (!onOneRow(boxes.map((r) => r.top + r.height / 2)) || !boxes.every((r) => r.right <= width.right + 1 && r.left >= width.left - 1)) continue;
    // The checklist's line is sized as if empty (inbox.css `.ib-st-edge`): its words should all stay on it too ("· as
    // of 2:40 PM"; what does not fit goes to a hidden second line), but a long step name may end in "…" rather than
    // cost the row its buttons: then the first level whose buttons fit is kept.
    if ([...buttons.querySelectorAll<HTMLElement>('.ib-st-words')].every((w) => w.scrollWidth <= w.clientWidth + 1 && w.scrollHeight <= w.clientHeight + 1)) kept = level;
    else if (first < 0) first = level;
  }
  const fit = draw(kept >= 0 ? kept : first >= 0 ? first : PHONE_FOOT_STEPS.length);
  markFootWraps(row);
  return fit;
}

/**
 * The phone foot's fit while `on` (a phone, the ended pair shown), again whenever the row's width changes or anything
 * in `sig` does: what the row shows, the text size and font (`useInboxTypeKey`), the 👍 button's emoji and words.
 * Null while off: the row is drawn as before, and the open questions fit themselves.
 */
export function usePhoneFootFit(row: RefObject<HTMLElement | null>, on: boolean, sig: readonly unknown[]): PhoneFootFit | null {
  const [fit, setFit] = useState<PhoneFootFit | null>(null);
  const fittedFor = useRef('');
  const run = useRef<(force?: boolean) => void>(() => {});
  run.current = (force = false) => {
    const el = row.current;
    if (!on || !el) {
      fittedFor.current = '';
      return;
    }
    const key = `${el.getBoundingClientRect().width}|${sig.join('|')}`;
    if (!force && key === fittedFor.current) return;
    fittedFor.current = key;
    const next = fitPhoneFootRow(el);
    setFit((current) => (current?.tokens === next?.tokens && current?.form === next?.form ? current : next));
  };
  // Every render (a button came or went, a count changed), and whenever the row's width changes.
  useLayoutEffect(() => run.current());
  useEffect(() => {
    const el = row.current;
    if (!on || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => run.current());
    observer.observe(el);
    // Words measured in a fallback font fit differently once the real one loads.
    void document.fonts?.ready.then(() => run.current(true));
    return () => observer.disconnect();
  }, [on, row]);
  return on ? fit : null;
}
