/**
 * The height a phone's row takes before it is first on screen. A row off screen skips its layout (`content-visibility`
 * in inbox.css) and takes the estimate its `contain-intrinsic-size` names until it is first laid out. The guesses there
 * were written for a row with a preview line: a common row without one (64 px) took 90 px, so every row first brought
 * into view (scrolling up after a drag of the indicator, or a fling) made the list shorter under the finger, up to
 * 78 px in a 200 px scroll, and the list shrank under a drag of the indicator.
 *
 * Here the estimate is what the list's own rows measure: the mean content height of the rows seen, apart by the
 * differences in shape between rows of one list (a preview line; else something on the third line, a badge or a
 * count, its own line in compact rows; else neither), set on the list as `--ib-mrow-pv-est`, `--ib-mrow-bd-est` and
 * `--ib-mrow-est`, which every phone row's `contain-intrinsic-size` takes over its guess. It follows any Rows setting,
 * text size and width with no number to keep in step, and the share of long names that take two lines.
 *
 * A new estimate is set only when it cannot move anything: while every row above the view has been laid out (the
 * view went no further than a screen at a time from the list's top), so only rows below the view take it. Never after
 * a drag of the indicator or a jump until the list is back at its top, and never by moving the list's scroll. Rows
 * seen anywhere are counted. A shape takes the mean once `MIN_ROWS` of its rows were seen; before that, its guess.
 * Another look clears it (the new look's guesses, as before); another width only measures again.
 */

/** Rows measured before the means are taken as settled: no more are looked at until the look or the width changes. */
const ENOUGH = 300;
/**
 * Rows of a shape seen before its mean is used (fewer: one long name could put it further off than the guess). A row
 * with nothing on line 3 takes fewer: its guess is a three-line row's, further off than the mean of any few real
 * ones, and a phone's first screen (rows near the view are not laid out in Safari) may show only a few of them.
 */
const MIN_ROWS = 8;
const MIN_PLAIN_ROWS = 3;
/** Places down the view's middle looked at for its first row (a group's band may cover the top). */
const PROBES = 8;
/** The estimate changes when a mean moved this far from it (px). */
const MIN_CHANGE = 0.5;
/** Looks again in a row, each after a frame, while rows in view are not laid out yet (a browser that never lays them out stops). */
const AGAIN = 5;
/** Rows looked at in one look at most (the rows in view and the ones laid out below them). */
const WALK = 80;
export const ROW_ESTIMATE_VAR = '--ib-mrow-est';
export const BADGE_ROW_ESTIMATE_VAR = '--ib-mrow-bd-est';
export const PREVIEW_ROW_ESTIMATE_VAR = '--ib-mrow-pv-est';
const ROW = '.ib-mrow:not(.ib-prrow)';
/** A row with a preview line, as inbox.css picks it for `--ib-mrow-pv-est`. */
const WITH_PREVIEW = ':scope > .ib-m3 > .ib-pv';
/** Else a row with something on its third line (a badge, a count, a pin), as inbox.css picks it for `--ib-mrow-bd-est`. */
const WITH_BADGES = ':scope > .ib-m3:not(:empty)';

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
const meanOf = (m: Mean, min = MIN_ROWS) => (m.count >= min ? Math.round((m.sum / m.count) * 100) / 100 : null);

export function makeRowEstimate() {
  let seen = new WeakSet<Element>();
  let plain: Mean = { sum: 0, count: 0 };
  let badges: Mean = { sum: 0, count: 0 };
  let preview: Mean = { sum: 0, count: 0 };
  let look: string | null = null;
  let width = -1;
  /** How far down (the list's scroll px) every row has been laid out: the view went no further than a screen at a time from the top. */
  let reach = 0;
  /** Looks again in a row for rows in view not laid out yet. */
  let again = 0;

  /** The row's height inside its padding and border, as `contain-intrinsic-size` names it. */
  const contentHeight = (el: Element, height: number) => {
    const cs = getComputedStyle(el);
    const px = (v: string) => parseFloat(v) || 0;
    return height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
  };
  const show = (root: HTMLElement, name: string, value: number | null) => {
    const was = parseFloat(root.style.getPropertyValue(name));
    if (value !== null && !(Math.abs(value - was) < MIN_CHANGE)) root.style.setProperty(name, `${value}px`);
  };

  return {
    /** Rows above the view may have come, gone or moved (rows not laid out among them): no new estimate until the top. */
    rowsChanged() {
      reach = 0;
    },
    /**
     * Every row in `view` measured (each once); the estimate set when a mean moved and no row above the view can move.
     * True: rows in view are not laid out yet, so a look after the next frame measures them.
     */
    note(root: HTMLElement, view: DOMRect): boolean {
      const nowLook = root.closest('.ib-listcol')?.className ?? '';
      if (nowLook !== look || root.clientWidth !== width) {
        // Another look: its own guesses until its rows are measured, as a list without this had. Another width (turned
        // sideways): the estimate stays (rows not laid out keep their height), measured again from here.
        if (look !== null && nowLook !== look) {
          for (const name of [ROW_ESTIMATE_VAR, BADGE_ROW_ESTIMATE_VAR, PREVIEW_ROW_ESTIMATE_VAR]) root.style.removeProperty(name);
        }
        look = nowLook;
        width = root.clientWidth;
        seen = new WeakSet();
        plain = { sum: 0, count: 0 };
        badges = { sum: 0, count: 0 };
        preview = { sum: 0, count: 0 };
      }
      const clean = root.scrollTop <= reach + 1;
      if (clean) reach = Math.max(reach, root.scrollTop + root.clientHeight);
      let waiting = false;
      if (plain.count + badges.count + preview.count < ENOUGH && view.height > 0 && document.elementFromPoint) {
        const x = view.left + view.width / 2;
        let el: Element | null = null;
        for (let i = 0; i < PROBES && !el; i++) {
          const hit = document.elementFromPoint(x, view.top + ((i + 0.5) * view.height) / PROBES)?.closest(`.ib-group > ${ROW}`) ?? null;
          el = hit && root.contains(hit) ? hit : null;
        }
        // The rows in view, and on below it while the browser lays them out (it lays out rows near the view too).
        for (let walked = 0; el && walked < WALK; el = nextRow(el), walked++) {
          const box = el.getBoundingClientRect();
          const shown = laidOut(el);
          if (box.top >= view.bottom && !shown) break;
          if (!shown && box.height > 0 && !seen.has(el)) waiting = true;
          if (seen.has(el) || box.height <= 0 || !shown) continue;
          seen.add(el);
          const mean = el.querySelector(WITH_PREVIEW) ? preview : el.querySelector(WITH_BADGES) ? badges : plain;
          mean.sum += contentHeight(el, box.height);
          mean.count++;
        }
      }
      // Rows in view not laid out yet (drawn since the last frame): looked at again after the next frames, a few times.
      again = waiting && again < AGAIN ? again + 1 : 0;
      if (clean) {
        show(root, ROW_ESTIMATE_VAR, meanOf(plain, MIN_PLAIN_ROWS));
        show(root, BADGE_ROW_ESTIMATE_VAR, meanOf(badges));
        show(root, PREVIEW_ROW_ESTIMATE_VAR, meanOf(preview));
      }
      return again > 0;
    },
  };
}
