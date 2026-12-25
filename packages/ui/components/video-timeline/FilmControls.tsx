import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { filmTime, togglePlay } from './film';
import { SHORT_HIDES } from './FilmFrame';
import { FilmIcon } from './icons';
import { clock } from './scale';

export const RATES = [0.5, 1, 1.2, 1.5, 1.7, 2] as const;

type WebKitFilm = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/** The film and its timeline over the whole screen; an iPhone gives that to the film alone. */
export function toggleFullScreen(player: HTMLElement | null, film: WebKitFilm | null): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else if (player?.requestFullscreen) void player.requestFullscreen().catch(() => {});
  else film?.webkitEnterFullscreen?.();
}

/** What a film's controls show of it; the time is written to its element, never rendered per frame. */
export function useFilmFacts(videoRef: RefObject<HTMLVideoElement | null>, time: RefObject<HTMLElement | null>, tenths: boolean, screen: () => HTMLElement | null) {
  const ownScreen = useRef(screen);
  ownScreen.current = screen;
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState({ volume: 1, muted: false });
  const [rate, setRate] = useState(1);
  const [full, setFull] = useState(false);

  useEffect(() => {
    const film = videoRef.current;
    if (!film) return undefined;
    let frame = 0;
    const write = () => {
      const words = clock(filmTime(film), tenths);
      if (time.current && time.current.textContent !== words) time.current.textContent = words;
    };
    const tick = () => {
      write();
      frame = film.paused || film.ended ? 0 : requestAnimationFrame(tick);
    };
    const moved = () => {
      setPlaying(!film.paused && !film.ended);
      if (frame === 0) tick();
    };
    const loud = () => setSound({ volume: film.volume, muted: film.muted });
    const paced = () => setRate(film.playbackRate);
    const screened = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === ownScreen.current());
    const events = ['play', 'pause', 'ended', 'seeking', 'seeked', 'timeupdate'] as const;
    for (const type of events) film.addEventListener(type, moved);
    film.addEventListener('volumechange', loud);
    film.addEventListener('ratechange', paced);
    document.addEventListener('fullscreenchange', screened);
    screened();
    moved();
    loud();
    paced();
    return () => {
      cancelAnimationFrame(frame);
      for (const type of events) film.removeEventListener(type, moved);
      film.removeEventListener('volumechange', loud);
      film.removeEventListener('ratechange', paced);
      document.removeEventListener('fullscreenchange', screened);
    };
  }, [videoRef, time, tenths]);

  return { playing, sound, rate, full };
}

export function FilmControls({ videoRef, playerRef, span, touch, speed, zoom, onZoom, strip }: {
  /** Whether there is a strip to zoom. */
  strip: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  playerRef: RefObject<HTMLElement | null>;
  span: number | null;
  touch: boolean;
  /** The host's own speed control; `null`: it draws one elsewhere; absent: this row's. */
  speed?: ReactNode;
  zoom: { out: boolean; in: boolean };
  onZoom: (factor: number) => void;
}) {
  const time = useRef<HTMLSpanElement>(null);
  /** A film this short is told in tenths. */
  const tenths = span !== null && span < 10;
  const { playing, sound, rate, full } = useFilmFacts(videoRef, time, tenths, () => playerRef.current);

  const film = () => videoRef.current;
  const quiet = `flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35 ${touch ? 'size-11' : 'size-8'}`;
  /** A row too narrow for all of it leaves the zoom to the fingers and the wheel. */
  const zooms = `flex shrink-0 ${SHORT_HIDES} ${span !== null && span >= 3600 ? '@max-[392px]/row:hidden' : '@max-[344px]/row:hidden'}`;
  const silent = sound.muted || sound.volume === 0;
  return (
    <div className={`@container/row relative z-10 flex w-full items-center ${touch ? 'h-11' : 'h-9 gap-0.5'}`} data-film-controls="">
      <button type="button" className={quiet.replace('text-muted-foreground', 'text-foreground')} aria-label={playing ? 'Pause' : 'Play'} onClick={() => film() && togglePlay(film()!)} data-film-play={playing ? 'playing' : 'paused'}>
        <FilmIcon name={playing ? 'pause' : 'play'} />
      </button>
      <span className="ml-1 min-w-0 overflow-hidden whitespace-nowrap text-[13px] tabular-nums text-muted-foreground" data-film-time="">
        <span ref={time} className="font-medium text-foreground">0:00</span>
        {span !== null && ` / ${clock(span, tenths)}`}
      </span>
      <span className="min-w-0 flex-1" />
      {strip && <span className={zooms}>
      <button type="button" className={quiet} aria-label="Zoom the timeline out" disabled={!zoom.out} onClick={() => onZoom(1 / 1.8)} data-film-zoom="out">
        <FilmIcon name="minus" />
      </button>
      <button type="button" className={quiet} aria-label="Zoom the timeline in" disabled={!zoom.in} onClick={() => onZoom(1.8)} data-film-zoom="in">
        <FilmIcon name="plus" />
      </button>
      </span>}
      {speed === undefined ? (
        <select
          className="h-8 shrink-0 cursor-pointer appearance-none rounded-md bg-transparent px-2 text-center text-xs font-medium tabular-nums text-muted-foreground outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Playback speed"
          value={rate}
          onChange={(event) => {
            const video = film();
            if (video) video.playbackRate = Number(event.currentTarget.value);
          }}
          data-film-speed=""
        >
          {[...new Set([...RATES, rate])].sort((a, b) => a - b).map((one) => (
            <option key={one} value={one}>{`${Number(one.toFixed(2))}x`}</option>
          ))}
        </select>
      ) : (
        speed
      )}
      <span className="group relative flex shrink-0">
        <button
          type="button"
          className={quiet}
          aria-label={silent ? 'Unmute' : 'Mute'}
          onClick={() => {
            const video = film();
            if (!video) return;
            if (silent && video.volume === 0) video.volume = 1;
            video.muted = !silent;
          }}
          data-film-mute=""
        >
          <FilmIcon name={silent ? 'muted' : 'sound'} />
        </button>
        {!touch && (
          <span className="invisible absolute bottom-full left-1/2 z-30 flex -translate-x-1/2 rounded-lg bg-popover px-3 py-2.5 shadow-lg ring-1 ring-foreground/10 group-focus-within:visible group-hover:visible">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={silent ? 0 : sound.volume}
              aria-label="Volume"
              className="h-1 w-24 cursor-pointer accent-primary"
              onChange={(event) => {
                const video = film();
                if (!video) return;
                video.volume = Number(event.currentTarget.value);
                video.muted = false;
              }}
              data-film-volume=""
            />
          </span>
        )}
      </span>
      <button type="button" className={quiet} aria-label={full ? 'Leave full screen' : 'Full screen'} onClick={() => toggleFullScreen(playerRef.current, film())} data-film-full="">
        <FilmIcon name="expand" />
      </button>
    </div>
  );
}
