/** Dots that keep moving at no cost to the page: every picture of them is drawn once, on one tall canvas that steps past its box. */
import { sizeCanvas } from './decode';

export const STEP_MS = 140;
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** The Inbox ends a file's work itself; a window that missed it ends it this much later. */
export const LATE_MS = 1_500;

/** `draw` paints everything from the top; it shows `size` px of it, `by` px further at each of `steps`. */
export function moveDots(canvas: HTMLCanvasElement, box: { width: number; height: number; by: number; steps: number }, draw: (pen: CanvasRenderingContext2D, height: number) => void): Animation | null {
  const height = box.height + (reduced() ? 0 : box.by * box.steps);
  const pen = sizeCanvas(canvas, box.width, height);
  if (!pen) return null;
  draw(pen, height);
  if (reduced()) return null;
  return canvas.animate([{ transform: `translateY(${-box.by * box.steps}px)` }, { transform: 'none' }], { duration: STEP_MS * box.steps, iterations: Infinity, easing: `steps(${box.steps})` });
}

export function dot(pen: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  pen.moveTo(x + r, y);
  pen.arc(x, y, r, 0, Math.PI * 2);
}
