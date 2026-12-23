const HOLD_MS = 2000;
const PERSON = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export function holdWallScroll(wall: HTMLElement, top: number, tile: HTMLElement | null): () => void {
  let done = false;
  const apply = () => {
    if (done) return;
    wall.scrollTop = top;
    tile?.scrollIntoView({ block: 'nearest' });
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
  const timer = setTimeout(() => stop(), HOLD_MS);
  function stop(): void {
    if (done) return;
    done = true;
    observer?.disconnect();
    clearTimeout(timer);
    for (const type of PERSON) wall.removeEventListener(type, stop, true);
  }
  for (const type of PERSON) wall.addEventListener(type, stop, { capture: true, passive: true });
  if (observer) {
    observer.observe(wall);
    for (const child of wall.children) observer.observe(child);
  }
  apply();
  return stop;
}
