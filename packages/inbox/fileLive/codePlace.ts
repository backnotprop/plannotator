import { sameAs } from './diff';

/** Newer text for an open code file: the line at the top of the view stays where it is, also when lines came or went above it. */
export function holdCodePlace(root: HTMLElement, was: string, is: string): () => void {
  const lines = root.querySelector('diffs-container')?.shadowRoot;
  const scroller = [...root.querySelectorAll<HTMLElement>('*'), ...(lines?.querySelectorAll<HTMLElement>('pre, code') ?? [])].find((el) => el.scrollTop > 0);
  if (!lines || !scroller) return () => {};
  const top = scroller.getBoundingClientRect().top;
  const row = [...lines.querySelectorAll<HTMLElement>('[data-line]')].find((el) => el.getBoundingClientRect().bottom > top);
  if (!row) return () => {};
  const at = row.getBoundingClientRect().top;
  const now = lineNow(was.split('\n'), is.split('\n'), Number(row.dataset.line));
  return () => {
    const next = lines.querySelector(`[data-line="${now}"]`);
    if (next) scroller.scrollTop += next.getBoundingClientRect().top - at;
  };
}

/** Where line `n` stands in the newer text: with the nearest line at or above it that stayed. */
function lineNow(was: readonly string[], is: readonly string[], n: number): number {
  const match = sameAs(was, is);
  for (let i = n; i > 0; i -= 1) {
    const at = match.indexOf(i - 1);
    if (at !== -1) return Math.min(at + 1 + n - i, is.length);
  }
  return Math.min(n, is.length);
}
