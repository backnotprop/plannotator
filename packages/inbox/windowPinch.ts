/**
 * Pinching over an HTML page on a phone zooms the whole Inbox window: the frame
 * sits in the window, and the browser keeps pinch for itself (approval
 * "inbox-html-attachments-phone": one finger is the page's, pinch the window's).
 * So the toolbar, the pill and the card grow with the window and slide out of
 * the view, and they tuck while it is zoomed.
 *
 * The scale is read here, in the parent: the page in the frame has no way to
 * set it, and no message of its own is involved.
 *
 * The web has no call that sets a window's zoom back. The lever is the
 * viewport meta's `initial-scale`: when a page changes it, Chromium puts the
 * zoom back to the initial scale at its next layout. The tag is written with
 * another initial scale and back to its own in the same moment, so it never
 * stays changed and never limits pinch. (A `maximum-scale=1` clamp held for two
 * frames was sometimes not taken in, and the next file opened zoomed.) iOS
 * Safari keeps a zoom the person made, so there it is expected to do nothing,
 * and a zoom can stay on the next file; the tools stay tucked there until the
 * person pinches out.
 */

import { useCallback, useSyncExternalStore } from 'react';

/** Over this the window counts as zoomed (a pinch that barely moved does not). */
export const PINCH_TUCK_SCALE = 1.05;

function subscribe(onChange: () => void): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  viewport.addEventListener('resize', onChange);
  viewport.addEventListener('scroll', onChange);
  return () => {
    viewport.removeEventListener('resize', onChange);
    viewport.removeEventListener('scroll', onChange);
  };
}

export function isWindowPinched(): boolean {
  return (window.visualViewport?.scale ?? 1) > PINCH_TUCK_SCALE;
}

const never = () => () => {};

/** Whether the window is zoomed now, and again whenever that changes. Off (`enabled` false): always false, with no listener. */
export function useWindowPinched(enabled: boolean): boolean {
  const read = useCallback(() => enabled && isWindowPinched(), [enabled]);
  return useSyncExternalStore(enabled ? subscribe : never, read, () => false);
}

/** The tag with another initial scale: enough for the browser to reset the zoom, never drawn. */
const otherInitialScale = (content: string) =>
  /initial-scale\s*=/.test(content) ? content.replace(/initial-scale\s*=\s*[\d.]+/, 'initial-scale=1.01') : `${content}, initial-scale=1.01`;

/** Ask the browser to take a zoomed window back to its full view (see the header for how far that goes). */
export function releaseWindowZoom(): void {
  if (!isWindowPinched()) return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  const original = meta.content;
  meta.content = otherInitialScale(original);
  meta.content = original;
}
