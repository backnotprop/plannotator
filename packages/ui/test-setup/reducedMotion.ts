/**
 * The diagram camera eases its program-made moves (Fit, the zoom steps, a reveal) over ~180 ms, and under
 * `prefers-reduced-motion: reduce` lands them at once. A test that checks where such a move lands, not how it gets
 * there, asks for reduced motion with this, and calls the returned restore when it is done.
 */
export function preferReducedMotion(win: Window = window): () => void {
  const original = win.matchMedia;
  win.matchMedia = ((query: string) => {
    if (!query.includes('prefers-reduced-motion')) return original.call(win, query);
    return {
      matches: query.includes('reduce'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof win.matchMedia;
  return () => {
    win.matchMedia = original;
  };
}
