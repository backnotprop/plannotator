/**
 * The sidebar's brand mark: Workspaces' Tater sprite as the Workspaces app
 * draws it in its sidebar: 24 frames of 77x88 at 2x, shown 44 px high,
 * mirrored, looping over 3.5 s. It pauses while offscreen or while the
 * window is not in front, and under prefers-reduced-motion it shows its first frame (inbox.css, `ib-tater`).
 */
import { watchMarkMotion } from '../agents/motion';
import spriteSheet from '../assets/tater-sidebar.webp';

function watchTater(frame: HTMLSpanElement | null) {
  if (!frame) return;
  const strip = frame.firstElementChild as HTMLElement;
  return watchMarkMotion(frame, off => { strip.style.animationPlayState = off ? 'paused' : 'running'; }, { restsAway: true });
}

export function TaterMark() {
  // A one-frame window over the sprite strip; the strip slides by `transform` (composited, inbox.css).
  return (
    <span ref={watchTater} className="ib-tater" aria-hidden="true">
      <span
        className="ib-tater-strip"
        data-sprite="tater-sidebar"
        style={{ backgroundImage: `url(${spriteSheet})` }}
      />
    </span>
  );
}
