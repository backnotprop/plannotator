/**
 * The height a phone's row takes before it is first on screen. A row off screen skips its layout (`content-visibility`
 * in inbox.css) and takes the estimate its `contain-intrinsic-size` names until it is first laid out. The guesses there
 * were written for a row with a preview line: a common row without one (64 px) took 90 px, so every row first brought
 * into view (scrolling up after a drag of the indicator, or a fling) made the list shorter under the finger, up to
 * 78 px in a 200 px scroll, and the list shrank under a drag of the indicator.
 *
 * Here the estimate is what the list's own rows measure: the mean content height of every row seen in view, rows with
 * a preview and rows without apart (the one difference in shape between rows of one list), set on the list as
 * `--ib-mrow-est` and `--ib-mrow-pv-est`, which every phone row's `contain-intrinsic-size` takes over its guess. It
 * follows any Rows setting, text size and width with no number to keep in step, and is measured anew when the list's
 * look or width changes. A change of the estimate keeps a row in the view where it is: rows never on screen above it
 * take the new height.
 */

/** Rows measured before the means are taken as settled: no more are looked at until the look or the width changes. */
const ENOUGH = 300;
/** Places down the view's middle looked at for its first row (a group's band may cover the top). */
const PROBES = 8;
/** The estimate changes when a mean moved this far from it (px). */
const MIN_CHANGE = 0.5;
export const ROW_ESTIMATE_VAR = '--ib-mrow-est';
export const PREVIEW_ROW_ESTIMATE_VAR = '--ib-mrow-pv-est';
const ROW = '.ib-mrow:not(.ib-prrow)';
/** A row with a preview line, as inbox.css picks it for `--ib-mrow-pv-est`. */
const WITH_PREVIEW = ':scope > .ib-m3 > .ib-pv';

/**
 * The row has its own height, not the estimate: its contents are laid out. A row that came into view since the last
 * frame is not yet (a scroll event comes before the frame that lays it out); it is measured at a later look. A browser
 * that cannot tell (no `checkVisibility`) measures nothing, and the guesses stay.
 */
const laidOut = (el: Element) => {
  const inside = el.firstElementChild;
  return !!inside && typeof inside.checkVisibility === 'function' && inside.checkVisibility({ contentVisibilityAuto: true });
};

/** The list's next row after `el`: in its group, else the first of a later group's. */
function nextRow(el: Element): Element | null {
  for (let s = el.nextElementSibling; s; s = s.nextElementSibling) if (s.matches(ROW)) return s;
  for (let g = el.parentElement?.nextElementSibling; g; g = g.nextElementSibling) {
    const first = g.matches('.ib-group') ? g.querySelector(`:scope > ${ROW}`) : null;
    if (first) return first;
  }
  return null;
}

type Mean = { sum: number; count: number };
const meanOf = (m: Mean) => (m.count > 0 ? Math.round((m.sum / m.count) * 100) / 100 : null);

export function makeRowEstimate() {
  let seen = new WeakSet<Element>();
  let plain: Mean = { sum: 0, count: 0 };
  let preview: Mean = { sum: 0, count: 0 };
  let key = '';
  let shown: [number, number] | null = null;

  /** The row's height inside its padding and border, as `contain-intrinsic-size` names it. */
  const contentHeight = (el: Element, height: number) => {
    const cs = getComputedStyle(el);
    const px = (v: string) => parseFloat(v) || 0;
    return height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
  };

  return {
    /**
     * Every row in `view` measured (each once); the estimate set when a mean moved. True: the list's scroll was moved
     * to keep a row in view where it is (the caller's own scroll, not the person's).
     */
    note(root: HTMLElement, view: DOMRect): boolean {
      const now = `${root.clientWidth}|${root.closest('.ib-listcol')?.className ?? ''}`;
      if (now !== key) {
        key = now;
        seen = new WeakSet();
        plain = { sum: 0, count: 0 };
        preview = { sum: 0, count: 0 };
      }
      if (plain.count + preview.count >= ENOUGH || view.height <= 0 || !document.elementFromPoint) return false;
      const x = view.left + view.width / 2;
      let el: Element | null = null;
      for (let i = 0; i < PROBES && !el; i++) {
        const hit = document.elementFromPoint(x, view.top + ((i + 0.5) * view.height) / PROBES)?.closest(`.ib-group > ${ROW}`) ?? null;
        el = hit && root.contains(hit) ? hit : null;
      }
      // The row to hold where it is: the one across the view's middle.
      let held: Element | null = null;
      for (; el; el = nextRow(el)) {
        const box = el.getBoundingClientRect();
        if (box.top >= view.bottom) break;
        if (box.bottom > view.top + view.height / 2 && !held) held = el;
        if (seen.has(el) || box.height <= 0 || !laidOut(el)) continue;
        seen.add(el);
        const mean = el.querySelector(WITH_PREVIEW) ? preview : plain;
        mean.sum += contentHeight(el, box.height);
        mean.count++;
      }
      const a = meanOf(plain) ?? meanOf(preview);
      const b = meanOf(preview) ?? a;
      if (a === null || b === null) return false;
      const set = root.style.getPropertyValue(ROW_ESTIMATE_VAR) !== '';
      if (set && shown && Math.abs(a - shown[0]) < MIN_CHANGE && Math.abs(b - shown[1]) < MIN_CHANGE) return false;
      const top = held?.getBoundingClientRect().top ?? null;
      shown = [a, b];
      root.style.setProperty(ROW_ESTIMATE_VAR, `${a}px`);
      root.style.setProperty(PREVIEW_ROW_ESTIMATE_VAR, `${b}px`);
      if (!held || top === null) return false;
      const moved = held.getBoundingClientRect().top - top;
      if (Math.abs(moved) < 0.5) return false;
      root.scrollTop += moved;
      return true;
    },
  };
}
