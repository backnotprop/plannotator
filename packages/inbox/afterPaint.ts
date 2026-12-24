/** Runs `run` after the next frame has painted; returns a cancel. */
export function afterPaint(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof requestAnimationFrame !== 'function') {
    timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** Settles once the next frame has painted; a page that paints none (hidden) does not wait for it. */
export function painted(): Promise<void> {
  return new Promise((done) => {
    const cancel = afterPaint(() => (clearTimeout(cap), done()));
    const cap = setTimeout(() => (cancel(), done()), 500);
  });
}
