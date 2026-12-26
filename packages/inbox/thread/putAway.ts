/**
 * A long thread puts away the content of messages far above the view that are done and untouched; each `<article>`
 * stays, at its exact height, with its words for a screen reader. Drawn again, it has its own height at once.
 */
import { flushSync } from 'react-dom';
import { afterPaint } from '../afterPaint';
import { whenIdle } from '../fileStage';
import { atEnd } from '../seenOnSight';
import { createDrawNear } from './drawNear';

export const AWAY_AFTER_MS = 5 * 60_000;
export const KEEP_NEWEST = 20;
/** A shorter thread puts nothing away: open messages it takes. */
export const AWAY_FROM = 200;
/** Chromium alone: WebKit takes about twice as long to scroll back up through messages it draws again. */
export const awayFromHere = () => (/Chrome\/\d/.test(navigator.userAgent) ? AWAY_FROM : Infinity);
/** Messages put away or brought back in one task. */
export const AWAY_BATCH = 20;
const STILL_MS = 150;

/** Parts that play, wait for the person, hold what they typed or opened, or take their size late. */
const STAYS = [
  'video, audio, iframe, canvas, object, embed, form, input, textarea, select, details[open]',
  '[contenteditable]:not([contenteditable="false"]), [aria-busy="true"], [role="alert"], [data-popup-open]',
  '[data-question-key], [data-action-card], [data-run-card], [data-secret-card], [data-plan-card], [data-permission], [data-page-actions]',
  '[data-diagram-block], [data-diagram-inline], [data-diagram-svg]',
  '[data-co-under], [data-ib-unsized], [data-comment-open]',
].join(', ');
const UNFINISHED = '[data-folded], [data-sending], :is([data-arrival], [data-new]):not([data-sighted])';

interface Host {
  elements: ReadonlyMap<string, HTMLElement>;
  idOf(target: EventTarget | null): string | null;
  /** Draw this message again. */
  notify(id: string): void;
  awayFrom: number;
}

export type PutAway = ReturnType<typeof createPutAway>;

export function createPutAway({ elements, idOf, notify, awayFrom }: Host) {
  /** Each message put away, with its words. */
  const away = new Map<string, string>();
  const farSince = new Map<string, number>();
  const touched = new Set<string>();
  const pinned = new Set<HTMLElement>();
  let queue: string[] = [];
  let root: HTMLElement | null = null;
  let sweep: ReturnType<typeof setTimeout> | undefined;
  let sweepAt = Infinity;
  let cancelNext: (() => void) | null = null;
  let resized: ResizeObserver | null = null;
  let width = 0;
  let top = 0;
  let scrolledAt = -Infinity;
  let fingers = 0;

  const still = () => fingers === 0 && performance.now() - scrolledAt >= STILL_MS;
  const drawnBox = (el: HTMLElement) => el.getBoundingClientRect();
  /** To the top of what follows, so a margin that ran out of the content is kept too. */
  const reach = (el: HTMLElement) => (el.nextElementSibling ? drawnBox(el.nextElementSibling as HTMLElement).top - drawnBox(el).top : 0);

  const sweepIn = (ms: number) => {
    const at = performance.now() + ms;
    if (at >= sweepAt) return;
    clearTimeout(sweep);
    sweepAt = at;
    sweep = setTimeout(() => {
      sweepAt = Infinity;
      whenIdle(put);
    }, ms);
  };

  function put() {
    if (!root?.isConnected) return;
    if (!still()) return sweepIn(STILL_MS);
    if (root.clientHeight === 0) return sweepIn(AWAY_AFTER_MS);
    const now = performance.now();
    const edge = drawnBox(root).top;
    const selection = document.getSelection();
    const all = [...root.querySelectorAll<HTMLElement>('[data-message-article]')];
    if (all.filter((el) => !el.hasAttribute('data-folded')).length < awayFrom) return sweepIn(AWAY_AFTER_MS);
    const older = all.slice(0, -KEEP_NEWEST);
    const going: { id: string; el: HTMLElement; height: number; reach: number; words: string }[] = [];
    let more = false;
    for (const el of older) {
      const id = idOf(el);
      const since = id === null ? undefined : farSince.get(id);
      if (id === null || since === undefined || now - since < AWAY_AFTER_MS || away.has(id) || touched.has(id)) continue;
      if (going.length === AWAY_BATCH) {
        more = true;
        break;
      }
      const said = el.querySelector<HTMLElement>('.ib-msg');
      const box = drawnBox(el);
      if (!said || box.height === 0 || box.bottom > edge || el.matches(UNFINISHED) || el.querySelector(STAYS) || el.contains(document.activeElement) || (selection && !selection.isCollapsed && selection.containsNode(el, true))) {
        farSince.set(id, now);
        continue;
      }
      const head = el.querySelector<HTMLElement>('[data-fold-head]');
      going.push({ id, el, height: box.height, reach: reach(el), words: `${head?.getAttribute('aria-label') ?? head?.innerText ?? ''}\n${said.innerText}` });
    }
    if (going.length > 0) {
      for (const { id, el, height, words } of going) {
        el.style.boxSizing = 'border-box';
        el.style.height = `${height}px`;
        pinned.delete(el);
        away.set(id, words);
      }
      flushSync(() => going.forEach(({ id }) => notify(id)));
      const off = going.map(({ el, reach: was }) => was - reach(el));
      going.forEach(({ el, height }, i) => {
        if (Math.abs(off[i]!) > 0.01) el.style.height = `${height + off[i]!}px`;
      });
    }
    const next = [...farSince].filter(([id]) => !away.has(id) && !touched.has(id)).reduce((least, [, since]) => Math.min(least, since), Infinity);
    if (more) sweepIn(0);
    else if (next < Infinity) sweepIn(Math.max(1000, next + AWAY_AFTER_MS - now));
  }

  /**
   * In the commit that drew them again, and so before they are painted: they take their own height, whatever changed
   * meanwhile (the text size, the width, a line under them), with the reader's place held. A height that did not change
   * scrolls nothing: a fling goes on.
   */
  function drawn() {
    const back = [...pinned].filter((el) => !el.querySelector('[data-put-away]'));
    if (back.length === 0) return;
    const rows = root ? [...root.querySelectorAll<HTMLElement>('[data-message-article]')] : [];
    const edge = root ? drawnBox(root).top : 0;
    const hold = root && root.scrollTop > 0 && atEnd(root) ? rows.at(-1) : rows.find((row) => drawnBox(row).bottom > edge);
    const was = hold ? drawnBox(hold).top : 0;
    for (const el of back) {
      el.style.height = '';
      el.style.boxSizing = '';
      pinned.delete(el);
    }
    const moved = hold ? drawnBox(hold).top - was : 0;
    if (root && Math.abs(moved) >= 0.5) root.scrollTop += moved;
  }

  function bring(ids: Iterable<string>) {
    const back = [...ids].filter((id) => away.delete(id));
    if (back.length === 0) return;
    for (const id of back) {
      const el = elements.get(id);
      if (el) pinned.add(el);
      if (farSince.has(id)) farSince.set(id, performance.now());
    }
    back.forEach(notify);
    sweepIn(AWAY_AFTER_MS);
  }

  const near = createDrawNear({ waiting: (id) => (away.has(id) ? elements.get(id) : undefined), bring });

  const within = (from: number, to: number) => [...away.keys()].filter((id) => {
    const el = elements.get(id);
    const box = el && drawnBox(el);
    return !!box && box.bottom >= from && box.top <= to;
  });

  /**
   * Those messages, nearest the end first, a batch after each paint: however many, no key waits for them all. Not in idle
   * time: a window drawing a long selection has none.
   */
  function bringSoon(ids: readonly string[]) {
    const known = new Set(queue);
    queue.push(...ids.filter((id) => !known.has(id)).reverse());
    const next = () => {
      cancelNext = null;
      queue = queue.filter((id) => away.has(id));
      bring(queue.splice(0, AWAY_BATCH));
      if (queue.length > 0) cancelNext = afterPaint(next);
    };
    if (queue.length > 0) cancelNext ??= afterPaint(next);
  }

  const onScroll = () => {
    if (!root) return;
    scrolledAt = performance.now();
    const leapt = Math.abs(root.scrollTop - top) > root.clientHeight;
    near.scrolled(root.scrollTop - top);
    top = root.scrollTop;
    if (!leapt || away.size === 0) return;
    const view = drawnBox(root);
    bring(within(view.top - view.height, view.bottom + view.height));
  };
  const onTouch = (event: Event) => {
    const id = idOf(event.target);
    if (id) touched.add(id);
  };
  const onFingers = (event: TouchEvent) => void (fingers = event.touches.length);
  const selected = () => {
    const selection = document.getSelection();
    if (away.size === 0 || !selection || selection.isCollapsed) return [];
    return [...away.keys()].filter((id) => {
      const el = elements.get(id);
      return !!el && selection.containsNode(el, true);
    });
  };
  const onSelection = () => bringSoon(selected());
  /** A copy takes what the thread holds, also one pressed before the selection is all back. */
  const onCopy = () => flushSync(() => bring(selected()));
  const onPrint = () => {
    // A thread off the screen is not printed.
    if (root && root.clientHeight > 0) flushSync(() => bring([...away.keys()]));
  };
  /** A part of a message scrolled inside it (wide code, a table) keeps its place. */
  const onInnerScroll = (event: Event) => {
    if (event.target !== root) onTouch(event);
  };
  // Not a press: a finger that scrolls the thread presses a message too.
  const TOUCHES = ['click', 'keydown', 'input'] as const;
  const FINGERS = ['touchstart', 'touchend', 'touchcancel'] as const;

  return {
    words: (id: string): string | null => away.get(id) ?? null,
    drawn,
    /** The text has another size or font: the kept heights are not theirs any more. */
    refit: () => bringSoon([...away.keys()]),
    start(scroller: HTMLElement | null) {
      if (!scroller || awayFrom === Infinity) return;
      root = scroller;
      near.start(scroller);
      top = root.scrollTop;
      root.addEventListener('scroll', onScroll, { passive: true });
      root.addEventListener('scroll', onInnerScroll, { capture: true, passive: true });
      for (const type of TOUCHES) root.addEventListener(type, onTouch, true);
      for (const type of FINGERS) root.addEventListener(type, onFingers as EventListener, { passive: true });
      document.addEventListener('selectionchange', onSelection);
      window.addEventListener('copy', onCopy, true);
      window.addEventListener('beforeprint', onPrint);
      if (typeof ResizeObserver === 'undefined') return;
      resized = new ResizeObserver(() => {
        const now = root!.clientWidth;
        // Not laid out (another view stands over the thread): it comes back at a width of its own.
        if (now === 0 || now === width) return;
        if (width !== 0) bringSoon([...away.keys()]);
        width = now;
      });
      resized.observe(root);
    },
    /** The message left the wide margin round the view, or came into it. */
    far(id: string, isFar: boolean) {
      if (!root) return;
      if (!isFar) {
        farSince.delete(id);
        if (away.has(id)) near.add(id);
      } else if (!farSince.has(id)) {
        near.drop(id);
        farSince.set(id, performance.now());
        sweepIn(AWAY_AFTER_MS);
      }
    },
    /** A jump lands on it: it and what will be in view with it. True when it was put away. */
    back(id: string): boolean {
      const el = elements.get(id);
      if (!el || !away.has(id)) return false;
      const box = drawnBox(el);
      const view = root?.clientHeight ?? 0;
      bring(new Set([id, ...within(box.top - view, box.bottom + view)]));
      return true;
    },
    forget(id: string) {
      away.delete(id);
      farSince.delete(id);
      touched.delete(id);
      const el = elements.get(id);
      if (el) pinned.delete(el);
    },
    stop() {
      clearTimeout(sweep);
      sweepAt = Infinity;
      cancelNext?.();
      cancelNext = null;
      near.stop();
      resized?.disconnect();
      root?.removeEventListener('scroll', onScroll);
      root?.removeEventListener('scroll', onInnerScroll, true);
      for (const type of TOUCHES) root?.removeEventListener(type, onTouch, true);
      for (const type of FINGERS) root?.removeEventListener(type, onFingers as EventListener);
      document.removeEventListener('selectionchange', onSelection);
      window.removeEventListener('copy', onCopy, true);
      window.removeEventListener('beforeprint', onPrint);
      root = null;
      away.clear();
      farSince.clear();
      pinned.clear();
      queue = [];
    },
  };
}
