import { useRef, useState, type ComponentProps, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { togglePlay } from './film';
import { useFilmAgain } from '../../utils/useFilmAgain';
import { FilmFrame, playerClass, type FilmFit } from './FilmFrame';
import { VideoTimeline, type VideoTimelineProps } from './VideoTimeline';

type Film = Omit<ComponentProps<'video'>, 'src' | 'controls' | 'ref'>;

/**
 * A film over its timeline: the one viewer every place that shows a film uses. `fill` fits both in the height it is
 * given; `flow` gives the film its own height, up to `tallest`, for a page that scrolls.
 */
export function VideoPlayer({ videoRef: given, src, name, ratio: known, span: long, fit = 'fill', tallest, film, overlay, under, underHeight = 0, again = false, className, ...timeline }: {
  videoRef?: RefObject<HTMLVideoElement | null>;
  /** The frame's shape, when the host knows it before the film does. */
  ratio?: number;
  span?: number | null;
  /** Props of the `<video>` itself. */
  film?: Film & Record<`data-${string}`, string | undefined>;
  /** Laid over the film, in its box. */
  overlay?: ReactNode;
  /** Between the timeline and the player's foot. */
  under?: ReactNode;
  /** Its height, with `fill`. */
  underHeight?: number;
  /** One that failed loads again once its server is back (`useFilmAgain`), for a host that does not see to it itself. */
  again?: boolean;
  className?: string;
} & FilmFit & Omit<VideoTimelineProps, 'videoRef' | 'playerRef' | 'span' | 'ratio'>) {
  const own = useRef<HTMLVideoElement>(null);
  const videoRef = given ?? own;
  const playerRef = useRef<HTMLDivElement>(null);
  const load = useFilmAgain(videoRef, src, again);
  const [learned, setLearned] = useState<{ span: number | null; ratio: number | null }>({ span: null, ratio: null });
  const ratio = learned.ratio ?? known ?? 16 / 9;
  const span = learned.span ?? long ?? null;
  const learn = (event: SyntheticEvent<HTMLVideoElement>) => {
    const { duration, videoWidth, videoHeight } = event.currentTarget;
    setLearned({ span: Number.isFinite(duration) && duration > 0 ? duration : null, ratio: videoWidth && videoHeight ? videoWidth / videoHeight : null });
  };
  return (
    <div
      ref={playerRef}
      className={`${playerClass(fit)} [&:fullscreen]:h-screen [&:fullscreen]:justify-center [&:fullscreen]:bg-background [&:fullscreen]:p-4 ${className ?? ''}`}
      data-claims-arrows="true"
      data-video-box=""
    >
      <FilmFrame ratio={ratio} fit={fit} tallest={tallest} touch={timeline.touch} under={underHeight}>
        <video
          playsInline
          preload="metadata"
          tabIndex={-1}
          aria-label={name}
          {...film}
          ref={videoRef}
          src={load.src.includes('#') ? load.src : `${load.src}#t=0.001`}
          className={`block size-full bg-black object-contain outline-none ${film?.className ?? ''}`}
          onLoadedMetadata={(event) => { learn(event); film?.onLoadedMetadata?.(event); }}
          onDurationChange={(event) => { learn(event); film?.onDurationChange?.(event); }}
          onError={(event) => { load.onError(); film?.onError?.(event); }}
          onClick={(event) => { togglePlay(event.currentTarget); film?.onClick?.(event); }}
        />
        {overlay}
      </FilmFrame>
      <VideoTimeline {...timeline} videoRef={videoRef} playerRef={playerRef} src={load.src} name={name} span={span} ratio={ratio} />
      {under}
    </div>
  );
}
