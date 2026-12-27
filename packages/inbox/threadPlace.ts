/**
 * Where the person is in a thread, kept while a file covers or narrows it
 * (the owner's report: closing a file put them back at the top of the thread).
 *
 * The thread's view changes shape around a file: beside it the thread is a
 * 440 px column (its messages reflow and grow taller), full screen it sits
 * under the file, and on a phone or a stacked window it is `display: none`
 * (WebKit drops a hidden box's scrollTop). A scrollTop number is therefore not
 * a place. A place is an element the person was looking at and how far it sat
 * from the top of the view: the tile or image they opened when it is on
 * screen, else the first thing that starts inside the view. Captured while the
 * old layout is still on screen, put back once the new one is laid out.
 */

export interface ThreadPlace {
  el: HTMLElement;
  /** Finds the element again if a render replaced it. */
  selector: string | null;
  /** Its top, from the top of the thread's view. */
  offset: number;
  /** The view's scrollTop, used when the element is gone. */
  scrollTop: number;
}

/** Which layout the thread is in; the place is read and put back each time it changes. */
export interface PlaceLayout {
  thread: string;
  /** No file open, a file beside the thread, or a file over it (full screen, a phone, a stacked window). */
  file: 'none' | 'side' | 'covered';
  /** The Artifacts grid stands in for the messages. */
  grid: boolean;
  /** A guided review is over the thread. */
  guide: boolean;
}

/** The layout as a string, for a hook's dependencies. */
export const placeLayoutKey = (layout: PlaceLayout): string => [layout.thread, layout.file, layout.grid ? 'grid' : '', layout.guide ? 'guide' : ''].join('|');

export function parsePlaceLayout(key: string): PlaceLayout {
  const [thread = '', file = 'none', grid = '', guide = ''] = key.split('|');
  return { thread, file: file === 'side' || file === 'covered' ? file : 'none', grid: grid === 'grid', guide: guide === 'guide' };
}

/** The messages are on screen (not under a file, the Artifacts grid or a guide). */
export const placeShown = (layout: PlaceLayout): boolean => layout.file !== 'covered' && !layout.grid && !layout.guide;

/**
 * Where a thread opens when no "New since you looked" or "Back from snooze" line shows. With nothing new: where it
 * stands, its latest message. The top when the whole thread fits; else the end of the thread, so the latest message
 * shows in full, unless that would cut off its top (it is taller than the view), when its top lands near the top of
 * the view (`landingTop`). The top as before when every message is new (never looked at: no line above the first)
 * and in a thread of one message (its top is the latest message's top).
 */
export function latestInViewTop(body: HTMLElement, phone = false): number {
  const end = body.scrollHeight - body.clientHeight;
  const articles = body.querySelectorAll<HTMLElement>('[data-message-article]');
  const latest = articles[articles.length - 1];
  if (end <= 0 || !latest || latest === articles[0] || body.querySelector('[data-message-article][data-new]')) return 0;
  return Math.max(0, Math.min(end, landingTop(latest, phone)));
}

/**
 * Where a thread lands on a message: just past its top line. The line parts it from the message above, which is
 * scrolled away, so at the view's top it would only read as a rule under the bar (the bar has none). A phone's bar
 * keeps its line, and the thread lands 6 px above the message there.
 */
export const landingTop = (message: HTMLElement, phone = false): number => (phone ? message.offsetTop - 6 : message.offsetTop + message.clientTop);

/** What may hold a place: message parts in reading order (a message's own box is a last resort, it is long). */
const PLACE_CANDIDATES = [
  '[data-fold-head]',
  '[data-open-head]',
  '.ib-co-person > summary',
  '[data-message-article] :is(p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, table, img, [data-attachment-id])',
].join(', ');

const laidOut = (el: Element): boolean => el.getClientRects().length > 0;

/** A selector that finds a tile, an image in a message's text or a message again after a render. */
export function placeSelector(el: HTMLElement): string | null {
  const message = el.closest<HTMLElement>('[data-message-article]')?.getAttribute('data-message-article');
  if (!message) return null;
  const scope = `[data-message-article="${CSS.escape(message)}"]`;
  const inline = el.getAttribute('data-inline-image');
  if (el instanceof HTMLImageElement && inline) return `${scope} img[data-inline-image="${CSS.escape(inline)}"]`;
  const attachment = el.getAttribute('data-attachment-id');
  if (attachment) {
    const band = el.closest('.ib-hatts-tiles') ? '.ib-hatts-tiles' : '.ib-attachments:not(.ib-hatts-tiles)';
    return `${scope} ${band} [data-attachment-id="${CSS.escape(attachment)}"]`;
  }
  if (el.hasAttribute('data-message-article')) return scope;
  return null;
}

/** The tile, image in the text or link a click or key in the thread was aimed at, if it could open a file. */
export function openerOf(target: EventTarget | null, body: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('[data-attachment-id], img[data-inline-image], a[href]');
  return el && body.contains(el) ? el : null;
}

/** Whether `el` opens the file `fileId`: its tile, its image in a message's text, or a link to it (`file=` in the deep link). */
export function opensFile(el: HTMLElement, fileId: string): boolean {
  if (el.getAttribute('data-attachment-id') === fileId || el.getAttribute('data-inline-image') === fileId) return true;
  const href = el instanceof HTMLAnchorElement ? el.getAttribute('href') : null;
  const hash = href?.startsWith('#') ? href.slice(1) : null;
  return hash !== null && new URLSearchParams(hash).get('file') === fileId;
}

/** The place on screen now, or null when the thread is not laid out (hidden, covered by the Artifacts grid). */
export function capturePlace(body: HTMLElement, preferred: HTMLElement | null): ThreadPlace | null {
  if (body.clientHeight === 0 || !laidOut(body)) return null;
  const view = body.getBoundingClientRect();
  const inView = (r: DOMRect) => r.bottom > view.top + 1 && r.top < view.bottom - 1;
  let el: HTMLElement | null = null;
  if (preferred && preferred.isConnected && body.contains(preferred) && laidOut(preferred) && inView(preferred.getBoundingClientRect())) el = preferred;
  if (!el) {
    let straddling: HTMLElement | null = null;
    for (const candidate of body.querySelectorAll<HTMLElement>(PLACE_CANDIDATES)) {
      const r = candidate.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) continue;
      if (r.top >= view.top - 0.5 && r.top < view.bottom) {
        el = candidate;
        break;
      }
      if (!straddling && inView(r)) straddling = candidate;
    }
    el ??= straddling;
  }
  if (!el) return { el: body, selector: null, offset: 0, scrollTop: body.scrollTop };
  return { el, selector: placeSelector(el), offset: el.getBoundingClientRect().top - view.top, scrollTop: body.scrollTop };
}

/** Whether the place's element is still wholly inside the view (after a change of layout). */
export function placeInView(body: HTMLElement, place: ThreadPlace): boolean {
  if (place.el === body || !place.el.isConnected || !body.contains(place.el) || !laidOut(place.el)) return false;
  const view = body.getBoundingClientRect();
  const r = place.el.getBoundingClientRect();
  return r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
}

/**
 * Where a jump or a landing (a link to a message, a search result, a card's question) brings its element in the
 * thread's view: centred, unless it is taller than the view, when its top comes in (centred, a message with many
 * pictures would show only their middle, and not who sent it or what it asks).
 */
export function landingBlock(body: HTMLElement, el: HTMLElement): ScrollLogicalPosition {
  return el.getBoundingClientRect().height > body.getBoundingClientRect().height ? 'start' : 'center';
}

/** A jump's way to its element: there, with the focus on it. */
export function goTo(body: HTMLElement, el: HTMLElement, still: boolean): void {
  el.scrollIntoView?.({ block: landingBlock(body, el), behavior: still ? 'auto' : 'smooth' });
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

/** Bring a landing's element there and hold it (`holdPlace`): counted from the view's top, so a reply bar opening below leaves it where it is. */
export function landOn(body: HTMLElement, el: HTMLElement, still: boolean, inputRoot: HTMLElement): () => void {
  const view = getComputedStyle(body);
  const top = (parseFloat(view.scrollPaddingTop) || 0) + (parseFloat(getComputedStyle(el).scrollMarginTop) || 0);
  const room = body.clientHeight - (parseFloat(view.scrollPaddingBottom) || 0) - top - el.getBoundingClientRect().height;
  const block = landingBlock(body, el);
  const offset = top + (block === 'center' ? room / 2 : 0);
  const place = { el, selector: placeSelector(el), offset, scrollTop: body.scrollTop };
  el.scrollIntoView?.({ block, behavior: still ? 'auto' : 'smooth' });
  return holdPlace(body, place, undefined, undefined, inputRoot, !still);
}

function placed(body: HTMLElement, place: ThreadPlace): HTMLElement | null {
  if (place.el !== body && place.el.isConnected && body.contains(place.el)) return place.el;
  return place.selector ? body.querySelector<HTMLElement>(place.selector) : null;
}

/** The scrollTop that puts the place back: its element at the same distance from the top of the view. */
export function placeTop(body: HTMLElement, place: ThreadPlace): number {
  const el = placed(body, place);
  if (el && laidOut(el)) return body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top - place.offset;
  return place.scrollTop;
}

/** Put the place back (`placeTop`). False when the thread is not laid out. */
export function restorePlace(body: HTMLElement, place: ThreadPlace): boolean {
  if (body.clientHeight === 0 || !laidOut(body)) return false;
  body.scrollTop = placeTop(body, place);
  return true;
}

/**
 * Safari 27 and later: Safari's engine, with scroll anchoring of its own. Turned back on while the thread is still
 * settling, it can move the view by hundreds of pixels with nothing changed.
 */
const safariAnchors = () => typeof navigator !== 'undefined' && navigator.vendor?.startsWith('Apple') === true && typeof CSS !== 'undefined' && CSS.supports?.('overflow-anchor', 'none') === true;

/** The holds at work on each view: the browser's anchoring is off from the first to the last. */
const holds = new WeakMap<HTMLElement, Set<() => void>>();

/** The app scrolls the thread elsewhere: every hold on the view ends, whoever started it (a file, a landing, the thread pane). */
export function stopHolds(body: HTMLElement): void {
  for (const stop of [...(holds.get(body) ?? [])]) stop();
}

/** How long a place is held after the last change of the thread's size (the sidebar's spring, a thumbnail loading). */
export const PLACE_HOLD_MS = 1200;

/**
 * Keep the place while the layout settles: the docked sidebar and the list
 * come back with a spring, thumbnails and fonts load, and each of those
 * reflows the messages under the view. Every resize of the view or of its
 * content puts the place back, until nothing has moved for PLACE_HOLD_MS (in Safari with anchoring of its own, for as
 * long as nobody touches the thread: see `safariAnchors`), or
 * anything else scrolls the thread: the person (a wheel, a touch, a key or a
 * press anywhere in `inputRoot`, the thread's whole pane: its foot and header
 * act on the thread too, and any scroll that leaves the view somewhere the hold
 * did not put it: PageDown with focus on the page, an overlay scrollbar
 * dragged; but not the browser's own clamp, the view moved up to the new end
 * of content that got shorter) or the app (a search result landing, a jump to
 * a card, `n`, an arrival followed; those also stop it before they scroll). Returns a
 * function that stops it. `onPlaced` hears each time it puts the place back. `glide`: a landing is on its way
 * to the place; its own scrolls do not end the hold, and a change of layout on the way turns the same scroll to the new spot.
 */
export function holdPlace(body: HTMLElement, place: ThreadPlace, onPlaced?: () => void, holdMs = PLACE_HOLD_MS, inputRoot: HTMLElement = body, glide = false): () => void {
  const target = () => Math.max(0, Math.min(placeTop(body, place), body.scrollHeight - body.clientHeight));
  let gliding = glide && Math.abs(body.scrollTop - target()) > 1;
  if (typeof ResizeObserver !== 'function') return () => {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The scrollTop the hold last left the view at; a scroll that finds the view elsewhere is not the hold's. */
  let heldAt = body.scrollTop;
  const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
  // The browser's scroll anchoring would move the view itself as the layout settles (a window stacking or
  // unstacking after this effect), and that scroll cannot be told from the person's: off while the hold puts
  // the place back instead.
  const held = holds.get(body) ?? new Set();
  holds.set(body, held.add(stop));
  body.style.overflowAnchor = 'none';
  let over = false;
  const untilTouched = safariAnchors();
  const startedAt = performance.now();
  const onScroll = () => {
    if (gliding) {
      heldAt = body.scrollTop;
      if (Math.abs(heldAt - target()) <= 1) gliding = false;
      return;
    }
    if (Math.abs(body.scrollTop - heldAt) <= 1) return;
    // The browser's own clamp, not a scroll: the content got shorter under a view held at its end (a thread at its
    // foot while the sidebar springs back and its pictures shrink), and the browser moved the view up to the new end.
    // The hold goes on, and puts the place back once the content is long enough again. The person's own scrolls
    // stop it by their wheel, touch, key or press; an overlay scrollbar dragged up is not at the end.
    const end = Math.max(0, body.scrollHeight - body.clientHeight);
    if (body.scrollTop < heldAt && Math.abs(body.scrollTop - end) <= 1) {
      heldAt = body.scrollTop;
      return;
    }
    stop();
  };
  const settle = () => {
    // Long after the landing its element can be gone for good, and the scrollTop kept for that is of another time.
    if (performance.now() - startedAt > holdMs && !placed(body, place)) return stop();
    if (gliding) body.scrollTo({ top: target(), behavior: 'smooth' });
    else if (restorePlace(body, place)) {
      heldAt = body.scrollTop;
      onPlaced?.();
    }
    arm();
  };
  const observer = new ResizeObserver(settle);
  /** A line put in above, or taken out, long after the landing: no part that was there changes size. */
  const parts = untilTouched ? new MutationObserver(() => {
    for (const child of body.children) observer.observe(child, { box: 'border-box' });
    settle();
  }) : null;
  function stop() {
    if (over) return;
    over = true;
    observer.disconnect();
    parts?.disconnect();
    held.delete(stop);
    if (held.size === 0) body.style.overflowAnchor = '';
    if (timer) clearTimeout(timer);
    timer = null;
    for (const type of inputs) inputRoot.removeEventListener(type, stop, true);
    body.removeEventListener('scroll', onScroll);
  }
  function arm() {
    if (timer) clearTimeout(timer);
    timer = untilTouched ? null : setTimeout(stop, holdMs);
  }
  // The view by its inner box, its parts by their outer one: padding that changes on either moves the words.
  observer.observe(body);
  for (const child of body.children) observer.observe(child, { box: 'border-box' });
  parts?.observe(body, { childList: true });
  for (const type of inputs) inputRoot.addEventListener(type, stop, { capture: true, passive: true });
  body.addEventListener('scroll', onScroll, { passive: true });
  arm();
  return stop;
}
