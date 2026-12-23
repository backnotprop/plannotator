import { flushPendingHighlights } from '@plannotator/ui/utils/codeHighlight';
import { registry, searchHitRanges } from '../search/highlight';

/** Styled in find.css. */
const FOUND = 'ib-find';
const FOUND_NOW = 'ib-find-now';

export interface FindMarks {
  /** The words in one message now, first to last. */
  read: (article: HTMLElement) => Range[];
  setNow: (id: string | null) => void;
  stop: () => void;
}

const idOf = (article: Element) => article.getAttribute('data-message-article') ?? '';

/**
 * Marks the words in the messages that match, near the view only: a long thread with everything open is never read whole.
 * What a message draws later (it opens, its code is coloured, a comment lands on it) is read again.
 */
export function markFinds(body: HTMLElement, terms: readonly string[], ids: readonly string[]): FindMarks {
  const hits = new Set(ids);
  const near = new Map<HTMLElement, Range[]>();
  let now: string | null = null;
  let frame = 0;
  const read = (article: HTMLElement): Range[] => {
    flushPendingHighlights(article);
    const ranges = searchHitRanges(article, terms);
    near.set(article, ranges);
    return ranges;
  };
  const draw = () => {
    const api = registry();
    if (!api) return;
    const current: Range[] = [];
    const others: Range[] = [];
    for (const [article, ranges] of near) (idOf(article) === now ? current : others).push(...ranges);
    api.highlights.set(FOUND, new api.Highlight(...others));
    api.highlights.set(FOUND_NOW, new api.Highlight(...current));
  };
  const seen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) read(target as HTMLElement);
      else near.delete(target as HTMLElement);
    }
    draw();
  }, { root: body, rootMargin: '50% 0px' });
  const watch = () => {
    for (const article of body.querySelectorAll<HTMLElement>('[data-message-article]')) if (hits.has(idOf(article))) seen.observe(article);
  };
  const drawn = new MutationObserver(() => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      watch();
      for (const article of [...near.keys()]) {
        if (article.isConnected) read(article);
        else near.delete(article);
      }
      draw();
    });
  });
  watch();
  drawn.observe(body, { childList: true, subtree: true });
  return {
    read: (article) => {
      const ranges = read(article);
      draw();
      return ranges;
    },
    setNow: (id) => {
      now = id;
      draw();
    },
    stop: () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      drawn.disconnect();
      const api = registry();
      api?.highlights.delete(FOUND);
      api?.highlights.delete(FOUND_NOW);
    },
  };
}
