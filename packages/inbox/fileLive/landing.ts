/** A document's blocks before and after newer text takes its place, and the reader's place kept between the two. */
import { textOf } from './decode';
import type { Block } from '@plannotator/ui/types';
import { pairsOf, sameAs } from './diff';

export interface OldBlock {
  id: string;
  /** What it is compared by: its text, or its source where it draws something else (a diagram, a picture). */
  key: string;
  text: string;
  top: number;
  bottom: number;
  /** Newer text the reader has not had on screen yet. */
  unseen: boolean;
}
export interface Snapshot {
  blocks: OldBlock[];
  view: { top: number; height: number };
}
export interface Landed {
  blocks: HTMLElement[];
  match: number[];
  pair: number[];
}

/** Where the reader's eye is taken to be: a third of the way down, at most this far. */
const EYE_MAX = 260;

export const blocksIn = (root: Element): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>('[data-block-id]')].filter((el) => !el.parentElement?.closest('[data-block-id]'));

const keyOf = (el: HTMLElement, sources: ReadonlyMap<string, string>): string => {
  const text = el.textContent ?? '';
  return text.trim() && !el.querySelector('svg, canvas, iframe, img') ? text : `\0${sources.get(el.dataset.blockId ?? '') ?? text}`;
};
export const sourcesOf = (blocks: readonly Block[]): Map<string, string> => new Map(blocks.map((block) => [block.id, block.content]));

export function snapshotOf(scroll: HTMLElement, sources: ReadonlyMap<string, string>, unseen: ReadonlySet<Element>): Snapshot {
  const { top, height } = scroll.getBoundingClientRect();
  return {
    view: { top, height },
    blocks: blocksIn(scroll).map((el) => {
      const rect = el.getBoundingClientRect();
      return { id: el.dataset.blockId ?? '', key: keyOf(el, sources), text: textOf(el), top: rect.top, bottom: rect.bottom, unseen: unseen.has(el) };
    }),
  };
}

export function landedOn(scroll: HTMLElement, sources: ReadonlyMap<string, string>, before: Snapshot): Landed {
  const blocks = blocksIn(scroll);
  const match = sameAs(before.blocks.map((b) => b.key), blocks.map((el) => keyOf(el, sources)));
  return { blocks, match, pair: pairsOf(before.blocks.map((b) => b.text), blocks.map(textOf), match) };
}

/** The block to hold still: the one nearest the reader's eye, a changed one only when none that stayed is about as near. */
export function anchorOf(before: Snapshot, { blocks, match, pair }: Landed): { el: HTMLElement; top: number; same: boolean } | null {
  const { top, height } = before.view;
  const eye = top + Math.min(height / 3, EYE_MAX);
  let best: { el: HTMLElement; top: number; same: boolean } | null = null;
  let least = Infinity;
  pair.forEach((old, j) => {
    const was = before.blocks[old];
    if (!was) return;
    const same = match[j] === old;
    const away = eye < was.top ? was.top - eye : eye > was.bottom ? eye - was.bottom : 0;
    const seen = was.bottom > top + 1 && was.top < top + height;
    const cost = away + (same ? 0 : height / 4) + (seen ? 0 : height);
    if (cost < least) [best, least] = [{ el: blocks[j]!, top: was.top, same }, cost];
  });
  return best;
}

/** Scrolls so the anchor is where it was. Returns what the page's start or end did not let it take back, in px. */
export function holdPlace(scroll: HTMLElement, anchor: { el: HTMLElement; top: number }): number {
  const off = () => anchor.el.getBoundingClientRect().top - anchor.top;
  const by = off();
  if (Math.abs(by) < 0.25) return 0;
  scroll.scrollTop += by;
  return off();
}
