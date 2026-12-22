import type { CSSProperties, ReactNode } from 'react';

/** `fill` fits the film and its timeline in the height given, together in its middle; `flow` gives it its own height, up to `tallest`. */
export interface FilmFit {
  fit?: 'fill' | 'flow';
  tallest?: string;
}

/** The ruler's and the strip's heights, a finger's on a phone. */
export const stripSize = (touch: boolean) => (touch ? { ruler: 26, strip: 56, foot: 12 } : { ruler: 22, strip: 52, foot: 10 });

/** What is left of the strip for a film whose frames can't be read: a slim bar under the ruler. */
export const SLIM = 8;

/** Height of the controls and the gap over them; the strip's own is `--strip`. */
const controlsHeight = (touch: boolean) => (touch ? 44 : 36) + 4;

/** Too short for both, the strip gives way before the film does. */
export const SHORT_HIDES = '[@container_player_(max-height:270px)]:hidden';

// `--strip` follows what the strip shows (`data-film-strip`): frames, a slim bar, or nothing.
export const playerClass = (fit: FilmFit['fit'] = 'fill') => `[--strip:84px] has-[[data-film-strip=touch]]:[--strip:94px] has-[[data-film-strip=slim]]:[--strip:40px] has-[[data-film-strip=slim-touch]]:[--strip:46px] has-[[data-film-strip=none]]:[--strip:0px] flex w-full min-w-0 flex-col gap-1 ${fit === 'fill' ? 'h-full min-h-0 justify-center [container:player/size]' : ''}`;

/** The film's own box, at its shape. */
export function FilmFrame({ ratio, fit = 'fill', tallest = '60vh', touch = false, under = 0, children }: { ratio: number; touch?: boolean; /** Height the host adds under the timeline. */ under?: number; children: ReactNode } & FilmFit) {
  const fill = `min(100cqw, calc((100cqh - var(--strip) - ${controlsHeight(touch) + under}px) * ${ratio}))`;
  const size = { '--film': fit === 'fill' ? fill : `min(100%, calc(${tallest} * ${ratio}))`, '--film-full': fit === 'fill' ? fill : `min(100%, calc((100vh - var(--strip) - ${controlsHeight(touch) + under + 32}px) * ${ratio}))`, aspectRatio: ratio } as CSSProperties;
  return (
    <div className="relative [@container_player_(max-height:270px)]:[--strip:0px] w-(--film) shrink-0 self-center in-[:fullscreen]:w-(--film-full)" style={size} data-video-film="">
      {children}
    </div>
  );
}

/** The player's shape before there is a film to give it: nothing moves when it comes. */
export function VideoPlayerShell({ ratio, fit = 'fill', tallest, touch = false, filmClass = '' }: { ratio: number; touch?: boolean; filmClass?: string } & FilmFit) {
  const { ruler, strip, foot } = stripSize(touch);
  return (
    <div className={playerClass(fit)} aria-hidden="true">
      <FilmFrame ratio={ratio} fit={fit} tallest={tallest} touch={touch}>
        <div className={`size-full bg-black ${filmClass}`} />
      </FilmFrame>
      <div>
        <div className={touch ? 'h-11' : 'h-9'} />
        <div data-film-strip={touch ? 'touch' : ''} className={`rounded-md bg-foreground/[0.07] ${SHORT_HIDES}`} style={{ height: strip, marginTop: ruler, marginBottom: foot }} />
      </div>
    </div>
  );
}
