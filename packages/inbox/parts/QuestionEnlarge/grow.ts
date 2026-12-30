/** Where an enlarged question grows from and settles back to (EnlargeDialog.tsx): the part of its card on screen. */
export interface Box { left: number; top: number; width: number; height: number }

/** The part of `el` that shows: its box cut by every ancestor that clips and by the window. Null: none of it does. */
export function visibleBox(el: Element): Box | null {
  const own = el.getBoundingClientRect();
  let left = Math.max(0, own.left);
  let top = Math.max(0, own.top);
  let right = Math.min(window.innerWidth, own.right);
  let bottom = Math.min(window.innerHeight, own.bottom);
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const cut = up.getBoundingClientRect();
    left = Math.max(left, cut.left);
    top = Math.max(top, cut.top);
    right = Math.min(right, cut.right);
    bottom = Math.min(bottom, cut.bottom);
  }
  return right - left >= 8 && bottom - top >= 8 ? { left, top, width: right - left, height: bottom - top } : null;
}

/** The transform (origin top left) that draws a panel standing at `to` over `from`. */
export function growTransform(from: Box, to: Box): string {
  if (to.width <= 0 || to.height <= 0) return 'none';
  const n = (value: number) => Math.round(value * 1000) / 1000;
  return `translate(${n(from.left - to.left)}px, ${n(from.top - to.top)}px) scale(${n(from.width / to.width)}, ${n(from.height / to.height)})`;
}
