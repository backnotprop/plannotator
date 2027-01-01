/** The quiet marks of an edit: dots beside each changed block until it was read, and its section's contents tick for one off screen. */
import { tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import type { Block } from '@plannotator/ui/types';

/** How long a block's mark stays once the block is on screen. */
const READ_MS = 4_000;
const FADE_MS = 200;

interface Mark {
  block: HTMLElement;
  line: HTMLElement;
  seen: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}
export interface MarksPlace {
  scroll: HTMLElement;
  layer: HTMLElement;
  /** The document's area, which holds the contents rail too. */
  area: HTMLElement;
  blocks: readonly Block[];
}

export const articleOf = (scroll: HTMLElement) => scroll.querySelector<HTMLElement>('[data-doc-text-root]') ?? scroll;

/** Where the marks stand: left of the text, in the layer's own px. */
export function gutterOf({ scroll, layer }: MarksPlace): number {
  const first = articleOf(scroll).querySelector<HTMLElement>('[data-block-id]') ?? articleOf(scroll);
  return first.getBoundingClientRect().left - layer.getBoundingClientRect().left;
}

/** Turns the contents ticks of these blocks' sections into dots; no rail on screen: the page's edge says up or down. Returns its undo. */
export function tickSections(place: MarksPlace, targets: readonly HTMLElement[], state: 'new' | 'editing'): () => void {
  if (targets.length === 0) return () => {};
  const { area, blocks, scroll } = place;
  const headings = tocHeadings(blocks, 4);
  const order = new Map(blocks.map((block, i) => [block.id, i]));
  const edges: HTMLElement[] = [];
  const ticked = new Set<HTMLElement>();
  const apply = () => {
    const markers = [...area.querySelectorAll<HTMLElement>('.pn-contents-rail-marker')];
    const wanted = new Set<HTMLElement>();
    for (const target of targets) {
      const at = order.get(target.dataset.blockId ?? '') ?? 0;
      const section = headings.findLastIndex((heading) => (order.get(heading.id) ?? 0) <= at);
      const marker = markers.findLast((each) => Number(each.dataset.contentsIndex) <= section) ?? markers[0];
      if (marker) wanted.add(marker);
    }
    for (const marker of ticked) if (!wanted.has(marker)) delete marker.dataset.live;
    ticked.clear();
    for (const marker of wanted) {
      ticked.add(marker);
      if (marker.dataset.live !== state) marker.dataset.live = state;
    }
    if (markers.length > 0) return void edges.splice(0).forEach((edge) => edge.remove());
    if (edges.length > 0) return;
    const view = scroll.getBoundingClientRect();
    const sides = new Set(targets.map((target) => (target.getBoundingClientRect().top < view.top ? 'top' : 'bottom')));
    for (const side of sides) {
      const edge = document.createElement('i');
      edge.className = 'ib-live-edge';
      edge.dataset.side = side;
      edge.dataset.live = state;
      area.append(edge);
      edges.push(edge);
    }
  };
  apply();
  // The rail draws its ticks anew once it has read the newer text.
  const observer = new MutationObserver(apply);
  observer.observe(area, { childList: true });
  const rail = area.querySelector('.pn-contents-rail-list');
  if (rail) observer.observe(rail, { childList: true });
  return () => {
    observer.disconnect();
    for (const marker of ticked) delete marker.dataset.live;
    for (const edge of edges) edge.remove();
  };
}

export interface Marks {
  unseen(): Set<Element>;
  dispose(): void;
}

/** `wait`: newer text that has not gone in yet; its marks stay until it does. */
export function markBlocks(place: MarksPlace, targets: readonly HTMLElement[], options: { wait?: boolean } = {}): Marks {
  const { scroll, layer } = place;
  let untick = () => {};
  let disposed = false;
  const marks = new Set<Mark>();
  for (const block of targets) {
    const line = document.createElement('i');
    line.className = 'ib-live-line';
    if (options.wait) line.dataset.wait = '';
    marks.add({ block, line, seen: false, timer: null });
  }
  // All in at once: an animation started between two of them would restyle the page for each.
  layer.append(...[...marks].map((mark) => mark.line));
  for (const { line } of marks) line.animate([{ opacity: 0 }, {}], { duration: FADE_MS, easing: 'ease-out' });
  const lay = () => {
    const origin = layer.getBoundingClientRect();
    const left = gutterOf(place) - 12;
    const all = [...scroll.querySelectorAll('[data-block-id]')];
    const rects = [...marks].map(({ block }) => {
      const shift = new DOMMatrixReadOnly(getComputedStyle(block).transform).m42;
      const rect = block.getBoundingClientRect();
      return { at: all.indexOf(block), top: rect.top - shift - origin.top, height: rect.height };
    });
    // Changed blocks that follow each other share one line.
    rects.forEach((rect, i) => {
      const next = rects[i + 1];
      if (next?.at === rect.at + 1) rect.height = next.top - rect.top;
    });
    [...marks].forEach(({ line }, i) => {
      line.style.transform = `translate(${left}px, ${rects[i]!.top}px)`;
      line.style.height = `${rects[i]!.height}px`;
    });
  };
  const resized = new ResizeObserver(lay);
  resized.observe(articleOf(scroll));
  const tick = () => {
    untick();
    untick = tickSections(place, [...marks].filter((mark) => !mark.seen).map((mark) => mark.block), 'new');
  };
  const end = () => {
    resized.disconnect();
    onScreen.disconnect();
    untick();
    for (const { line, timer } of marks) {
      if (timer) clearTimeout(timer);
      line.remove();
    }
    marks.clear();
  };
  const read = (mark: Mark) => {
    mark.line.animate([{}, { opacity: 0 }], { duration: FADE_MS, easing: 'ease-out', fill: 'forwards' }).onfinish = () => {
      mark.line.remove();
      marks.delete(mark);
      if (marks.size === 0 && !disposed) end();
    };
  };
  const onScreen = new IntersectionObserver(
    (entries) => {
      let moved = false;
      for (const entry of entries)
        for (const mark of marks) {
          if (mark.block !== entry.target || mark.seen === entry.isIntersecting) continue;
          if (entry.isIntersecting) {
            mark.seen = true;
            moved = true;
            if (!options.wait) mark.timer = setTimeout(() => read(mark), READ_MS);
          } else if (options.wait) {
            mark.seen = false;
            moved = true;
          }
        }
      if (moved || first) tick();
      first = false;
    },
    { root: scroll },
  );
  let first = true;
  for (const { block } of marks) onScreen.observe(block);
  lay();
  return {
    unseen: () => new Set([...marks].filter((mark) => !mark.seen).map((mark) => mark.block)),
    dispose: () => {
      disposed = true;
      end();
    },
  };
}
