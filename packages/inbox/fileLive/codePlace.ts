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

/** Where line `n` stands in the newer text: after the change it moves with the end, before or in it it keeps its number. */
function lineNow(was: readonly string[], is: readonly string[], n: number): number {
  let same = 0;
  while (same < Math.min(was.length, is.length) && was[was.length - 1 - same] === is[is.length - 1 - same]) same += 1;
  return n > was.length - same ? n + is.length - was.length : Math.min(n, is.length);
}
