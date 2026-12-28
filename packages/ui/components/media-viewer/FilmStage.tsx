import type { InboxVideoMark } from '@plannotator/core/inbox-types';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { LightboxAction, LightboxFilm } from '../lightboxImages';
import { momentOf, seekFilm, togglePlay, type FilmComment, type FilmDraft } from '../video-timeline';
import { RATES, toggleFullScreen, useFilmFacts } from '../video-timeline/FilmControls';
import { FilmStrip, type FilmStripHandle } from '../video-timeline/FilmStrip';
import { FilmIcon } from '../video-timeline/icons';
import { clock } from '../video-timeline/scale';
import { pressFilm } from '../video-timeline/VideoTimeline';
import { VideoMarkLayer, type MarkedMoment } from '../video-marks';
import { useFilmAgain } from '../../utils/useFilmAgain';
import { FADES, MenuRow, MoreMenu, ON_DARK, Waiting } from './chrome';

export interface FilmStageHandle {
  video: HTMLVideoElement | null;
  /** The film's own keys. True: it took this one. */
  key(event: KeyboardEvent): boolean;
  goTo(time: number): void;
}

const BAR = 48;
/** The bar's two rows where it is narrow: the line, then its buttons. */
const BAR_ROWS = 84;
/** The strip of frames over the line, and the gap to the film. */
const GROWN = 100;
/** Below this the strip has no room under the film: it stands over its foot. */
const ROOMY = 460;
const IDLE_MS = 2000;
/** A finger resting on the film this long, this still, comments on that spot. */
const HOLD_MS = 450;
const HOLD_SLOP = 10;
const FRAMES_OPEN = 'plannotator-viewer-frames-open';
const nothing = () => {};

function framesKept(): boolean {
  try {
    return localStorage.getItem(FRAMES_OPEN) === '1';
  } catch {
    return false;
  }
}

/** The film's whole screen is the page's, so the comment box and the viewer's own controls stay over it. */
const screen = () => document.documentElement;

export function FilmStage({ ref, film, name, touch, comments, marks, draft, mark, number, commenting, docked, actions, onMark, onHold, onComment, onStretch, onScrub, onReady, onFailed, onBack, onOutside, draftRef }: {
  ref?: Ref<FilmStageHandle>;
  film: LightboxFilm;
  name: string;
  touch: boolean;
  comments: readonly FilmComment[];
  marks: readonly MarkedMoment[];
  /** The comment being written: its moment or stretch, and its mark. */
  draft: FilmDraft | null;
  mark: InboxVideoMark | null;
  /** What the pin of the comment being written says. */
  number: string;
  commenting: boolean;
  /** A phone's comment box stands at the foot. */
  docked: boolean;
  actions: readonly LightboxAction[];
  onMark: (mark: InboxVideoMark) => void;
  /** Absent: a held finger does nothing. */
  onHold?: (time: number, mark: InboxVideoMark) => void;
  onComment: (id: string) => void;
  /** Absent: the film takes no comments. */
  onStretch?: (start: number, end: number | null) => void;
  onScrub?: () => void;
  /** The film's frame is laid out: the viewer grows it out of the small one. */
  onReady?: (frame: HTMLElement) => void;
  onFailed?: () => void;
  /** One that had failed is here after all. */
  onBack?: () => void;
  onOutside?: () => void;
  draftRef: Ref<HTMLElement>;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const poster = useRef<HTMLCanvasElement>(null);
  const strip = useRef<FilmStripHandle>(null);
  const time = useRef<HTMLSpanElement>(null);
  /** A moment asked for before the film could go there. */
  const start = useRef<number | null>(null);
  const [span, setSpan] = useState<number | null>(film.span ?? null);
  const [ratio, setRatio] = useState(film.ratio ?? 16 / 9);
  const load = useFilmAgain(video, film.src);
  const { failed } = load;
  const [waiting, setWaiting] = useState(true);
  const arrived = () => setWaiting(false);
  const [height, setHeight] = useState(0);
  const [kept, setKept] = useState(framesKept);
  const tenths = span !== null && span < 10;
  const { playing, sound, rate, full } = useFilmFacts(video, time, tenths, screen);

  useLayoutEffect(() => {
    const el = outer.current!;
    const read = () => setHeight(el.clientHeight);
    read();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  // The small film it was opened from: its picture until this one has its own, its moment, and its silence.
  useLayoutEffect(() => {
    const small = film.from?.();
    if (small instanceof HTMLVideoElement) {
      const canvas = poster.current;
      if (canvas && small.readyState >= 2 && small.videoWidth) {
        canvas.width = small.videoWidth;
        canvas.height = small.videoHeight;
        canvas.getContext('2d')?.drawImage(small, 0, 0);
      }
      small.pause();
    }
    if (frame.current) onReady?.(frame.current);
    // Once, as the film opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** A finger on a playing film first brings its controls back; the next tap pauses. */
  const woken = useRef(false);
  const quietly = useRef({ playing, commenting, draft });
  quietly.current = { playing, commenting, draft };
  useEffect(() => {
    const viewer = outer.current?.closest('[data-image-lightbox]');
    if (!viewer) return undefined;
    let last = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const busy = () => {
      const now = quietly.current;
      return !now.playing || now.commenting || now.draft !== null || viewer.querySelector('[data-film-bar]:hover, [data-lightbox-top]:hover, [aria-expanded="true"]') !== null;
    };
    const look = () => {
      const still = performance.now() - last;
      if (still >= IDLE_MS && !busy()) return void viewer.setAttribute('data-idle', '');
      if (quietly.current.playing) timer = setTimeout(look, Math.max(250, IDLE_MS - still));
    };
    const wake = (event: Event) => {
      last = performance.now();
      const hidden = viewer.hasAttribute('data-idle');
      if (event.type === 'pointerdown') woken.current = hidden && (event as PointerEvent).pointerType === 'touch';
      if (!hidden) return;
      viewer.removeAttribute('data-idle');
      clearTimeout(timer);
      look();
    };
    viewer.removeAttribute('data-idle');
    look();
    const moves = ['pointermove', 'pointerdown', 'focusin', 'keydown'] as const;
    for (const type of moves) viewer.addEventListener(type, wake, { passive: true });
    return () => {
      clearTimeout(timer);
      viewer.removeAttribute('data-idle');
      for (const type of moves) viewer.removeEventListener(type, wake);
    };
  }, [playing]);

  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** The click that ends a hold neither plays nor pauses. */
  const held = useRef(false);
  const letGo = () => {
    clearTimeout(press.current?.timer);
    press.current = null;
  };
  useEffect(() => letGo, []);

  const wide = useCallback(() => toggleFullScreen(screen(), video.current), []);
  const wasFull = useRef(typeof document !== 'undefined' && document.fullscreenElement !== null);
  useEffect(() => () => {
    if (!wasFull.current && document.fullscreenElement === screen()) void document.exitFullscreen().catch(nothing);
  }, []);

  useImperativeHandle(ref, () => ({
    get video() {
      return video.current;
    },
    key(event) {
      const target = event.target instanceof Element ? event.target : null;
      return target !== null && video.current !== null && pressFilm(event, target, video.current, strip.current);
    },
    goTo(to) {
      const now = video.current;
      if (!now) return;
      now.pause();
      if (now.readyState < 1) start.current = to;
      else seekFilm(now, to);
    },
  }));

  const anchorBar = mark ? null : draftRef;
  const barRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (typeof anchorBar === 'function') anchorBar(el);
      if (!el) return undefined;
      // The strip grows out of the line, over the bar's whole width: how far the line stands from the bar's ends.
      const place = () => {
        const line = el.querySelector<HTMLElement>('[data-film-line]');
        if (!line) return;
        el.style.setProperty('--line-start', `${line.offsetLeft}px`);
        el.style.setProperty('--line-end', `${el.clientWidth - line.offsetLeft - line.offsetWidth}px`);
      };
      place();
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
      observer?.observe(el);
      const line = el.querySelector('[data-film-line]');
      if (line) observer?.observe(line);
      return () => {
        observer?.disconnect();
        if (typeof anchorBar === 'function') anchorBar(null);
      };
    },
    [anchorBar],
  );
  const roomy = height >= ROOMY;
  const writing = commenting || draft !== null;
  /** Out of the film's way: always on a phone, and while a comment is placed, so no spot is under it. */
  const below = (touch && !full) || (writing && roomy);
  const hidden = failed || (docked && !roomy);
  const open = (writing && roomy) || kept;
  const bar = touch ? BAR_ROWS : BAR;
  const room = full && !writing ? 0 : hidden ? 0 : touch ? bar + (roomy ? GROWN : 0) + 8 : roomy ? BAR + GROWN - 4 : 16;
  const lift = below ? bar + (open && writing ? GROWN : 8) : 0;
  const silent = sound.muted || sound.volume === 0;
  const quiet = 'flex size-9 flex-none items-center justify-center rounded-full text-white/80 outline-none transition-[background-color,transform] duration-150 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-white/70 [@media(hover:hover)]:hover:bg-white/10 [@media(hover:hover)]:hover:text-white [@media(pointer:coarse)]:size-11';

  const line = (
    <FilmStrip
      videoRef={video}
      src={load.src}
      frameKey={film.key ?? film.src}
      span={span}
      ratio={ratio}
      name={name}
      comments={comments}
      onComment={onComment}
      draft={draft}
      onStretch={onStretch}
      onScrub={onScrub}
      touch={touch}
      onZoomRange={nothing}
      onShown={nothing}
      handle={strip}
      line
      open={open}
    />
  );
  const play = (
    <button type="button" className={quiet} aria-label={playing ? 'Pause' : 'Play'} onClick={() => video.current && togglePlay(video.current)} data-film-play={playing ? 'playing' : 'paused'}>
      <FilmIcon name={playing ? 'pause' : 'play'} />
    </button>
  );
  const when = (
    <span className="flex-none whitespace-nowrap px-1 text-[13px] tabular-nums text-white/60" data-film-time="">
      <span ref={time} className="text-white/90">0:00</span>
      {span !== null && ` / ${clock(span, tenths)}`}
    </span>
  );
  const rest = (
    <>
      <button
        type="button"
        className={quiet}
        aria-label={silent ? 'Unmute' : 'Mute'}
        onClick={() => {
          const now = video.current;
          if (!now) return;
          if (silent && now.volume === 0) now.volume = 1;
          now.muted = !silent;
        }}
        data-film-mute=""
      >
        <FilmIcon name={silent ? 'muted' : 'sound'} />
      </button>
      <MoreMenu up trigger={{ className: quiet, icon: <FilmIcon name="more" /> }} actions={actions}>
        {(close) => (
          <>
            <div role="group" aria-label="Playback speed" className="flex gap-0.5 p-1">
              {RATES.map((one) => (
                <button
                  key={one}
                  type="button"
                  role="menuitemradio"
                  aria-checked={rate === one}
                  className={`h-8 min-w-10 rounded-md px-1.5 text-[12.5px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-white/70 [@media(pointer:coarse)]:h-11 ${rate === one ? 'bg-white/15 text-white' : 'text-white/65 hover:bg-white/10 hover:text-white'}`}
                  onClick={() => {
                    if (video.current) video.current.playbackRate = one;
                    film.onRate?.(one);
                  }}
                  data-film-rate={one}
                >
                  {one}×
                </button>
              ))}
            </div>
            <MenuRow
              checked={kept}
              onSelect={() => {
                close();
                setKept(!kept);
                try {
                  localStorage.setItem(FRAMES_OPEN, kept ? '0' : '1');
                } catch {
                  // Storage blocked: it holds for this film.
                }
              }}
            >
              Keep frames open
            </MenuRow>
            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <MenuRow
                onSelect={() => {
                  close();
                  if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(nothing);
                  else void video.current?.requestPictureInPicture?.().catch(nothing);
                }}
              >
                Picture in picture
              </MenuRow>
            )}
          </>
        )}
      </MoreMenu>
      <button type="button" className={quiet} aria-label={full ? 'Leave full screen' : 'Full screen'} onClick={wide} data-film-full="">
        <FilmIcon name="expand" />
      </button>
    </>
  );

  return (
    <div
      ref={outer}
      className={`absolute ${full ? 'inset-0' : touch ? 'inset-x-0 bottom-[calc(68px+env(safe-area-inset-bottom))] top-[calc(64px+env(safe-area-inset-top))]' : 'inset-x-[4.2%] bottom-2 top-16'} ${docked ? '!bottom-2' : ''}`}
      style={ON_DARK}
      onClick={(event) => {
        if (event.target === event.currentTarget || (event.target as Element).hasAttribute('data-film-room')) onOutside?.();
      }}
      data-film-stage=""
    >
      <div className="absolute inset-x-0 top-0 flex items-center justify-center [container-type:size]" style={{ bottom: room }} data-film-room="">
        <div ref={frame} className="relative flex-none" style={{ width: `min(100cqw, calc(100cqh * ${ratio}))`, aspectRatio: ratio }} data-video-film="">
          <canvas ref={poster} className={`absolute inset-0 size-full bg-black object-contain ${full || touch ? '' : 'rounded-2xl'}`} aria-hidden="true" />
          <video
            ref={video}
            src={load.src.includes('#') ? load.src : `${load.src}#t=0.001`}
            playsInline
            preload="metadata"
            tabIndex={-1}
            aria-label={name}
            className={`absolute inset-0 size-full select-none object-contain outline-none [-webkit-touch-callout:none] in-[[data-idle]]:cursor-none ${full || touch ? '' : 'rounded-2xl ring-1 ring-white/10'}`}
            onLoadedMetadata={(event) => {
              const now = event.currentTarget;
              onBack?.();
              if (Number.isFinite(now.duration) && now.duration > 0) setSpan(now.duration);
              if (now.videoWidth && now.videoHeight) setRatio(now.videoWidth / now.videoHeight);
              if (film.rate) now.playbackRate = film.rate;
              const small = film.from?.();
              if (start.current !== null) seekFilm(now, start.current);
              else if (small instanceof HTMLVideoElement && small.currentTime > 0.1 && !small.ended) seekFilm(now, momentOf(small.currentTime));
            }}
            onDurationChange={(event) => {
              const { duration } = event.currentTarget;
              if (Number.isFinite(duration) && duration > 0) setSpan(duration);
            }}
            onError={() => {
              if (load.onError()) onFailed?.();
              else setWaiting(true);
            }}
            onWaiting={() => setWaiting(true)}
            onLoadedData={arrived}
            onCanPlay={arrived}
            onPlaying={arrived}
            // A phone may stop at the film's facts until it is played: that is not a wait.
            onSuspend={arrived}
            onPointerDown={(event) => {
              letGo();
              held.current = false;
              if (!onHold || commenting || failed || event.pointerType !== 'touch' || !event.isPrimary) return;
              const { clientX: x, clientY: y, currentTarget: now } = event;
              const time = now.currentTime;
              const timer = setTimeout(() => {
                press.current = null;
                held.current = true;
                const box = now.getBoundingClientRect();
                onHold(time, { shape: 'pin', x: (x - box.left) / box.width, y: (y - box.top) / box.height });
              }, HOLD_MS);
              press.current = { x, y, timer };
            }}
            onPointerMove={(event) => {
              const from = press.current;
              if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > HOLD_SLOP) letGo();
            }}
            onPointerUp={letGo}
            onPointerCancel={letGo}
            onContextMenu={(event) => {
              if (press.current || held.current) event.preventDefault();
            }}
            onClick={(event) => {
              if (held.current) return void (held.current = false);
              if (woken.current) woken.current = false;
              else if (!writing) togglePlay(event.currentTarget);
            }}
            onDoubleClick={() => {
              if (!writing && !touch) wide();
            }}
          />
          {waiting && !failed && <Waiting />}
          <VideoMarkLayer videoRef={video} ratio={ratio} marks={marks} draft={mark} initial={number} commenting={commenting && !failed} area draftRef={mark ? (draftRef as Ref<HTMLDivElement>) : undefined} onMark={onMark} onSelect={onComment} />
          {failed && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-2xl bg-[#161618] px-6 text-center text-[14px] text-white/75" data-video-unplayable="">
              This video can’t play here.
              {actions.filter((action) => action.href).map((action) => (
                <a key={action.label} href={action.href} download={action.download ?? ''} className="flex h-10 items-center rounded-full bg-white px-4 font-medium text-black">
                  {action.label}
                </a>
              ))}
            </div>
          )}
          {!hidden && (
            <div
              className={`pointer-events-none absolute bottom-0 left-1/2 z-10 w-full min-w-[min(320px,100vw)] -translate-x-1/2 ${FADES}`}
              data-film-bar=""
            >
              <div
                ref={barRef}
                className={`pointer-events-auto relative flex bg-(--film-bar) in-[[data-idle]]:pointer-events-none transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${touch ? 'flex-col px-4 pt-1' : 'items-center gap-1.5 px-1.5'} ${below ? `rounded-b-2xl ${open ? '' : 'rounded-t-2xl has-[[data-near]]:rounded-t-none'}` : full ? '' : 'rounded-b-2xl'}`}
                style={{ height: bar, transform: `translateY(${lift}px)` }}
              >
                {touch ? (
                  <>
                    {line}
                    <div className="-mx-2 flex items-center">{play}{when}<span className="flex-1" />{rest}</div>
                  </>
                ) : (
                  <>
                    {play}
                    <div className="min-w-0 flex-1 px-2">{line}</div>
                    {when}
                    {rest}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

