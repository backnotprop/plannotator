import { useRef, useSyncExternalStore } from 'react';
import { GALLERY_IMAGE_WIDTH, galleryCopyWidth } from './images';

/** Device pixels to a CSS pixel as the person sees it now: the screen, the browser's zoom, and a pinch. */
const screenScale = () => window.devicePixelRatio * (window.visualViewport?.scale ?? 1);

function onScreenScale(changed: () => void): () => void {
  const view = window.visualViewport;
  window.addEventListener('resize', changed);
  view?.addEventListener('resize', changed);
  return () => {
    window.removeEventListener('resize', changed);
    view?.removeEventListener('resize', changed);
  };
}

/**
 * The copy a gallery picture of shape `ratio` is drawn from here. It grows when the window moves to a sharper screen or
 * is zoomed, and never shrinks again while the picture is up: that would only fetch it once more.
 */
export function useGalleryCopy(ratio: number): number {
  const widest = useRef(0);
  const now = useSyncExternalStore(onScreenScale, () => galleryCopyWidth(ratio, screenScale()), () => GALLERY_IMAGE_WIDTH);
  widest.current = Math.max(widest.current, now);
  return widest.current;
}
