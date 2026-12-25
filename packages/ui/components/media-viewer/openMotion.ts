const EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';

const calm = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const onScreen = (box: DOMRect) => box.width > 8 && box.height > 8 && box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;

/**
 * The media grows out of the small one it was opened from, or goes back into it: `stage` holds the large one, drawn at
 * `large` (only its part on screen counts: a tall screenshot goes on below). Null: nothing to move (the small one is gone or off screen, reduced motion).
 */
export function growFrom(stage: HTMLElement, small: Element | null | undefined, large: DOMRect, back = false): Animation | null {
  if (!small?.isConnected || typeof stage.animate !== 'function' || calm()) return null;
  const from = small.getBoundingClientRect();
  if (!onScreen(from) || large.width < 8) return null;
  const host = stage.getBoundingClientRect();
  const left = Math.max(large.left, host.left);
  const top = Math.max(large.top, host.top);
  const scale = from.width / (Math.min(large.right, host.right) - left);
  const x = from.left - host.left - (left - host.left) * scale;
  const y = from.top + from.height / 2 - host.top - ((top + Math.min(large.bottom, host.bottom)) / 2 - host.top) * scale;
  const there = { transform: `translate(${x}px, ${y}px) scale(${scale})`, transformOrigin: '0 0' };
  const here = { transform: 'none', transformOrigin: '0 0' };
  return stage.animate(back ? [here, there] : [there, here], { duration: back ? 180 : 240, easing: EASE, fill: back ? 'forwards' : 'none' });
}
