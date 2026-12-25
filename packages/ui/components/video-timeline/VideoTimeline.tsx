import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { togglePlay } from './film';
import { FilmControls } from './FilmControls';
import { FilmStrip, type FilmStripHandle } from './FilmStrip';
import type { FilmComment, FilmDraft } from './types';

const NONE: readonly FilmComment[] = [];

export interface VideoTimelineProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** What holds the film and this timeline: the keys work while focus is in it, and full screen shows it. */
  playerRef: RefObject<HTMLElement | null>;
  /** The film's address, for reading its frames. */
  src: string;
  /** Names this version of the film: its frames are kept under it (default: `src`). */
  frameKey?: string;
  /** Its length in seconds, or null while (or when) it is not known: it plays, and the strip waits. */
  span: number | null;
  /** A frame's width over its height. */
  ratio: number;
  name: string;
  comments?: readonly FilmComment[];
  onComment?: (id: string) => void;
  /** The comment being written: its moment, and the end of its stretch. */
  draft?: FilmDraft | null;
  /** The person chose a stretch (`end` null: back to a moment), drawn on the strip or with a handle, which keeps its focus. Absent: no stretches. */
  onStretch?: (start: number, end: number | null, by: 'strip' | 'handle') => void;
  /** A press on the strip that is not a stretch or a comment: the film goes elsewhere. */
  onScrub?: () => void;
  speed?: ReactNode;
  /** A phone: larger targets, and no hover. */
  touch?: boolean;
}

/** The keys a film takes: Space plays, the arrows step a frame (Shift: a second), Home and End go to its ends. */
export function pressFilm(event: KeyboardEvent, target: Element, film: HTMLVideoElement, strip: FilmStripHandle | null): boolean {
  if (event.key === ' ') {
    if (target.closest('button, a')) return false;
    if (!event.repeat) togglePlay(film);
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (target.closest('[data-film-grip]')) return false;
    const way = event.key === 'ArrowLeft' ? -1 : 1;
    strip?.step(event.shiftKey ? { seconds: way } : { frames: way, held: event.repeat });
  } else if (event.key === 'Home' || event.key === 'End') strip?.step({ seconds: event.key === 'Home' ? -Infinity : Infinity });
  else return false;
  return true;
}

/**
 * A film's controls, ruler and strip of frames (`docs/agent-guides/inbox-files-and-guides.md`, "Videos"). Lay it under a
 * `<video>` with no `controls` of its own, both inside `playerRef`.
 */
export function VideoTimeline({ videoRef, playerRef, src, frameKey = src, span, ratio, name, comments = NONE, onComment, draft = null, onStretch, onScrub, speed, touch = false }: VideoTimelineProps) {
  const strip = useRef<FilmStripHandle>(null);
  const [zoom, setZoom] = useState({ out: false, in: false });
  const [shown, setShown] = useState(true);
  const onZoomRange = useCallback((next: { out: boolean; in: boolean }) => setZoom((was) => (was.out === next.out && was.in === next.in ? was : next)), []);

  // On the player itself, so a key it takes never reaches the window's own shortcuts.
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return undefined;
    const press = (event: KeyboardEvent) => {
      const film = videoRef.current;
      const target = event.target;
      if (!film || !(target instanceof HTMLElement) || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target.isContentEditable || target.closest('input, textarea, select, [role="menu"]')) return;
      if (!pressFilm(event, target, film, strip.current)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    player.addEventListener('keydown', press);
    return () => player.removeEventListener('keydown', press);
  }, [playerRef, videoRef]);

  return (
    <div className="w-full" data-video-timeline="">
      <FilmControls videoRef={videoRef} playerRef={playerRef} span={span} touch={touch} speed={speed} zoom={zoom} strip={shown} onZoom={(factor) => strip.current?.zoomBy(factor)} />
      <FilmStrip
        videoRef={videoRef}
        src={src}
        frameKey={frameKey}
        span={span}
        ratio={ratio}
        name={name}
        comments={comments}
        onComment={onComment}
        draft={draft}
        onStretch={onStretch}
        onScrub={onScrub}
        touch={touch}
        onZoomRange={onZoomRange}
        onShown={setShown}
        handle={strip}
      />
    </div>
  );
}
