import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref, type RefObject } from 'react';
import { filmTime, seekFilm } from './film';
import { SHORT_HIDES, SLIM, stripSize } from './FilmFrame';
import { FrameSteps } from './frameSteps';
import { FilmFrames } from './frames';
import { clamp, clampView, clock, maxZoom, spokenTime, spread, STRETCH_MIN, timeAt, wantedFrames, xOf, zoomAt, type StripView } from './scale';
import { MARKER, paintFrames, paintRuler, tileWidth } from './stripPaint';
import type { FilmComment, FilmDraft } from './types';
import type { VideoTimelineProps } from './VideoTimeline';

const PREVIEW = 208;
const PREVIEW_TALL = 150;
/** The controls above the ruler: the preview floats over the film, clear of them. */
const CONTROLS = 44;
const BAR_MIN = 24;
/** The line shows the whole film, however far the strip over it is zoomed. */
const WHOLE: StripView = { zoom: 1, scroll: 0 };
const NEAR_MS = 80;
const SETTLE_MS = 260;
const RULER = {
  label: 'absolute bottom-0 left-0 h-2 border-l border-foreground/25',
  tick: 'absolute bottom-0 left-0 h-1 border-l border-foreground/15',
};

export interface FilmStripHandle {
  zoomBy(factor: number): void;
  /** Move the playhead: by one frame, or by seconds. */
  step(by: { frames: 1 | -1; held: boolean } | { seconds: number }): void;
}

type Drag =
  | { kind: 'scrub'; pointer: number; resume: boolean; from: number; whole: boolean }
  | { kind: 'stretch'; pointer: number; edge: 'start' | 'end' | 'new'; anchor: number; whole: boolean }
  | { kind: 'bar'; pointer: number; grab: number }
  | { kind: 'pinch'; resume: boolean };

/**
 * The ruler, the film's frames, the comments on them and the playhead. Everything that moves with the film, the pointer
 * or the zoom is written to the elements by `paint`, at most once a screen frame; React renders only when the comments,
 * the film or the draft change.
 */
export function FilmStrip({ videoRef, src, frameKey, span, ratio, name, comments, onComment, draft, onStretch, onScrub, touch, onZoomRange, onShown, handle, line = false, open = false }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  frameKey: string;
  span: number | null;
  ratio: number;
  name: string;
  comments: readonly FilmComment[];
  onComment?: (id: string) => void;
  draft: FilmDraft | null;
  onStretch?: VideoTimelineProps['onStretch'];
  onScrub?: () => void;
  touch: boolean;
  onZoomRange: (range: { out: boolean; in: boolean }) => void;
  /** Whether there is a strip at all: a film with no length has none. */
  onShown: (shown: boolean) => void;
  handle: Ref<FilmStripHandle>;
  /** At rest a thin line with a knob, the whole film long; the strip stands over it while the line is in use, or `open`. */
  line?: boolean;
  open?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const run = useRef<HTMLSpanElement>(null);
  const { ruler: rulerHeight, strip: tall, foot } = stripSize(touch);
  /** Frames can't be read: a slim bar; its length is not known even with the film open: nothing. */
  const [bare, setBare] = useState<'slim' | 'none' | null>(null);
  const height = bare === 'slim' ? SLIM : tall;
  const shows = !(bare === 'none' && span === null);
  useEffect(() => onShown(shows), [shows, onShown]);
  const root = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const range = useRef<HTMLDivElement>(null);
  const grips = useRef<{ start: HTMLDivElement | null; end: HTMLDivElement | null }>({ start: null, end: null });
  const bar = useRef<HTMLDivElement>(null);
  const hoverLine = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const previewWidth = useRef(PREVIEW);
  const previewTime = useRef<HTMLSpanElement>(null);
  const markers = useRef(new Map<string, HTMLElement>());
  const frames = useRef<FilmFrames | null>(null);
  const steps = useRef<FrameSteps | null>(null);
  const view = useRef<StripView>({ zoom: 1, scroll: 0 });
  const width = useRef(0);
  const drag = useRef<Drag | null>(null);
  const live = useRef<{ start: number; end: number } | null>(null);
  const follow = useRef(true);
  const hovered = useRef<{ time: number; comment: string | null } | null>(null);
  const dirty = useRef(true);
  const scheduled = useRef(0);
  const [said, setSaid] = useState<string | null>(null);

  const sorted = useMemo(() => [...comments].sort((a, b) => a.time - b.time), [comments]);
  const now = useRef({ span, ratio, sorted, draft, onStretch });
  now.current = { span, ratio, sorted, draft, onStretch };

  const paint = () => {
    scheduled.current = 0;
    const { span: length, ratio: shape, sorted: list, draft: writing } = now.current;
    const w = width.current;
    const film = videoRef.current;
    if (!length || w <= 0 || !film) return;
    const at = filmTime(film);
    const playing = !film.paused && !film.ended;
    if (playing && !drag.current && view.current.zoom > 1) keepInView(at, length, w);
    const v = view.current;
    const place = (el: HTMLElement | null, x: number) => {
      if (!el) return;
      el.style.transform = `translateX(${x}px)`;
      el.style.visibility = x < -1 || x > w + 1 ? 'hidden' : '';
    };
    place(playhead.current, xOf(at, v, length, w));
    if (line) {
      if (knob.current) knob.current.style.transform = `translateX(${xOf(at, WHOLE, length, w)}px)`;
      if (run.current) run.current.style.transform = `scaleX(${clamp(at / length, 0, 1)})`;
    }
    if (dirty.current) {
      dirty.current = false;
      if (canvas.current) paintFrames(canvas.current, frames.current, v, length, w, tall, shape);
      if (line) {
        for (const one of list) {
          const dot = markers.current.get(`${one.id}:dot`);
          if (dot) dot.style.transform = `translateX(${xOf(one.time, WHOLE, length, w)}px)`;
          const part = markers.current.get(`${one.id}:part`);
          if (part) stretchTo(part, one.time, one.end ?? one.time, WHOLE, length, w);
        }
      }
      const seen = list.filter((one) => {
        const x = xOf(one.time, v, length, w);
        const shown = x >= -1 && x <= w + 1;
        const el = markers.current.get(one.id);
        if (el) el.style.display = shown ? '' : 'none';
        if (el && one.sent !== undefined) el.style.transform = `translateX(${x}px)`;
        const tail = markers.current.get(`${one.id}:range`);
        if (tail) stretchTo(tail, one.time, one.end ?? one.time, v, length, w);
        // A sent one keeps its place and moves no other.
        return shown && one.sent === undefined;
      });
      const xs = spread(seen.map((one) => xOf(one.time, v, length, w)), MARKER - 4, 0, w - MARKER);
      seen.forEach((one, i) => {
        const el = markers.current.get(one.id);
        if (el) el.style.transform = `translateX(${xs[i]}px)`;
      });
      if (ruler.current) paintRuler(ruler.current, RULER, v, length, w, xs);
      if (bar.current) {
        const long = Math.max(BAR_MIN, w / v.zoom);
        const zoomed = v.zoom > 1.001;
        bar.current.style.width = `${long}px`;
        bar.current.style.transform = `translateX(${zoomed ? (v.scroll / (w * (v.zoom - 1))) * (w - long) : 0}px)`;
        bar.current.style.opacity = zoomed ? '1' : '0';
        bar.current.style.pointerEvents = zoomed ? 'auto' : 'none';
      }
    }
    const on = live.current ?? (writing ? { start: writing.start, end: writing.end ?? writing.start } : null);
    if (range.current) {
      range.current.style.display = on ? '' : 'none';
      if (on) stretchTo(range.current, on.start, on.end, v, length, w);
    }
    if (on) {
      place(grips.current.start, xOf(on.start, v, length, w));
      place(grips.current.end, xOf(on.end, v, length, w));
    }
    const spot = hovered.current;
    if (hoverLine.current) hoverLine.current.style.opacity = spot && !drag.current ? '1' : '0';
    if (preview.current) preview.current.style.opacity = spot && !drag.current ? '1' : '0';
    if (spot) {
      const x = xOf(spot.time, v, length, w);
      place(hoverLine.current, x);
      if (preview.current) {
        const half = previewWidth.current / 2;
        preview.current.style.transform = `translateX(${Math.round(clamp(x - half, 0, Math.max(0, w - half * 2)))}px)`;
      }
    }
    if (playing) schedule();
  };
  const painter = useRef(paint);
  painter.current = paint;
  const schedule = useRef((full = false) => {
    if (full) dirty.current = true;
    if (scheduled.current === 0) scheduled.current = requestAnimationFrame(() => painter.current());
  }).current;

  /** Playing and zoomed in: the strip slides on once the playhead nears its end, unless the person scrolled away from it. */
  const keepInView = (at: number, length: number, w: number) => {
    const x = xOf(at, view.current, length, w);
    if (x >= 0 && x <= w * 0.92) follow.current = true;
    if (!follow.current || (x >= 0 && x <= w * 0.92)) return;
    const target = clampView({ zoom: view.current.zoom, scroll: view.current.scroll + x - w * 0.08 }, length, w);
    if (Math.abs(target.scroll - view.current.scroll) < 1) return;
    look(target);
  };

  const wantTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const want = (soon: boolean) => {
    clearTimeout(wantTimer.current);
    const ask = () => {
      const { span: length, ratio: shape } = now.current;
      const w = width.current;
      if (!length || w <= 0) return;
      const tile = tileWidth(shape, tall);
      frames.current?.want(wantedFrames(view.current, length, w, tile), ((tile / (w * view.current.zoom)) * length) / 3);
    };
    if (soon) ask();
    else wantTimer.current = setTimeout(ask, 90);
  };

  const look = (next: StripView) => {
    view.current = next;
    const { span: length } = now.current;
    if (length) onZoomRange({ out: next.zoom > 1.001, in: next.zoom < maxZoom(length, width.current) - 0.001 });
    schedule(true);
    want(false);
  };
  const zoomBy = (factor: number, x?: number) => {
    const film = videoRef.current;
    const { span: length } = now.current;
    const w = width.current;
    if (!length || !film || w <= 0) return;
    const head = xOf(filmTime(film), view.current, length, w);
    look(zoomAt(view.current, factor, x ?? (head >= 0 && head <= w ? head : w / 2), length, w));
  };

  const say = () => {
    const film = videoRef.current;
    const el = strip.current;
    const { span: length } = now.current;
    if (!film || !el || !length) return;
    const at = filmTime(film);
    el.setAttribute('aria-valuenow', String(Math.round(at * 10) / 10));
    el.setAttribute('aria-valuetext', `${spokenTime(at)} of ${spokenTime(length)}`);
  };
  const go = (time: number) => {
    const film = videoRef.current;
    const { span: length } = now.current;
    if (!film || !length) return;
    seekFilm(film, clamp(time, 0, length));
    schedule();
  };
  const step = (by: { frames: 1 | -1; held: boolean } | { seconds: number }) => {
    const film = videoRef.current;
    const { span: length } = now.current;
    if (!film || !length) return;
    film.pause();
    if ('frames' in by) {
      steps.current?.press(by.frames, by.held);
      return;
    }
    go(clamp(filmTime(film) + by.seconds, 0, length));
    reveal(filmTime(film));
    say();
  };
  const reveal = (time: number) => {
    const { span: length } = now.current;
    const w = width.current;
    if (!length || view.current.zoom <= 1) return;
    const x = xOf(time, view.current, length, w);
    if (x < 0 || x > w) look(clampView({ zoom: view.current.zoom, scroll: view.current.scroll + x - w / 2 }, length, w));
  };
  useImperativeHandle(handle, () => ({ zoomBy, step }));

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    const measure = () => {
      width.current = el.clientWidth;
      const { span: length } = now.current;
      if (!length) return;
      look(clampView(view.current, length, width.current));
      want(true);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // `look` and `want` read what is current through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [span, ratio, height, shows]);

  useLayoutEffect(() => {
    schedule(true);
  }, [sorted, draft, schedule]);

  // The film's own events move the playhead and decide when the frame reader stands aside.
  useEffect(() => {
    const film = videoRef.current;
    if (!film) return undefined;
    // Never while the pointer is on it: a press lands where it was aimed.
    const slim = () => {
      if (frames.current !== reader) return;
      if (root.current?.matches(':hover')) root.current.addEventListener('pointerleave', slim, { once: true });
      else setBare('slim');
    };
    const reader: FilmFrames = new FilmFrames({
      src,
      key: `${frameKey}@${tall}`,
      height: tall * Math.min(2, globalThis.devicePixelRatio || 1),
      onFrame: () => schedule(true),
      onPeek: (time, picture) => {
        if (!hovered.current || Math.abs(hovered.current.time - time) >= 0.001) return;
        previewCanvas.current?.toggleAttribute('data-empty', !picture);
        if (picture) drawPreview(picture, picture.videoWidth, picture.videoHeight);
      },
      onUnreadable: () => slim(),
    });
    setBare(null);
    const stepper = new FrameSteps(film, () => reader.frameLength, () => film.paused && drag.current === null);
    steps.current = stepper;
    const measured = () => setBare((was) => (Number.isFinite(film.duration) && film.duration > 0 ? (was === 'none' ? null : was) : 'none'));
    if (film.readyState >= 1) measured();
    // The film draws its own first frame before anything else of it is read.
    const begin = () => {
      if (frames.current) return;
      frames.current = reader;
      want(true);
      schedule(true);
    };
    const wait = setTimeout(begin, film.readyState >= 2 ? 0 : 2000);
    const yieldTo = () => reader.hold(drag.current !== null || film.seeking || (!film.paused && film.readyState < 3));
    const moved = () => {
      yieldTo();
      schedule();
      if (film.paused) say();
    };
    const settled = () => {
      moved();
      if (!drag.current && film.paused) reveal(filmTime(film));
    };
    const played = () => {
      follow.current = true;
      moved();
    };
    film.addEventListener('loadeddata', begin, { once: true });
    const events = ['timeupdate', 'seeking', 'pause', 'ended', 'waiting', 'canplay', 'loadedmetadata'] as const;
    for (const type of events) film.addEventListener(type, moved);
    film.addEventListener('loadedmetadata', measured);
    film.addEventListener('durationchange', measured);
    film.addEventListener('seeked', settled);
    film.addEventListener('play', played);
    say();
    return () => {
      clearTimeout(wait);
      clearTimeout(wantTimer.current);
      film.removeEventListener('loadeddata', begin);
      for (const type of events) film.removeEventListener(type, moved);
      film.removeEventListener('loadedmetadata', measured);
      film.removeEventListener('durationchange', measured);
      film.removeEventListener('seeked', settled);
      film.removeEventListener('play', played);
      reader.close();
      stepper.close();
      steps.current = null;
      frames.current = null;
      cancelAnimationFrame(scheduled.current);
      scheduled.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, frameKey, tall, videoRef]);
  useEffect(say, [span]);

  // Not React's: a wheel listener there is passive, and a pinch must not zoom the page.
  useEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    const localX = (clientX: number) => clientX - el.getBoundingClientRect().left;
    const wheel = (event: WheelEvent) => {
      const { span: length } = now.current;
      if (!length) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomBy(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.01)), localX(event.clientX));
        return;
      }
      const sideways = event.shiftKey && event.deltaX === 0 ? event.deltaY : Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : 0;
      if (sideways === 0 || view.current.zoom <= 1) return;
      event.preventDefault();
      follow.current = false;
      look(clampView({ zoom: view.current.zoom, scroll: view.current.scroll + sideways }, length, width.current));
    };
    let scale = 1;
    const gestureStart = (event: Event) => {
      event.preventDefault();
      scale = 1;
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      const { scale: next, clientX } = event as Event & { scale: number; clientX: number };
      if (fingers.current.size === 0) zoomBy(next / scale, localX(clientX));
      scale = next;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gestureStart);
    el.addEventListener('gesturechange', gestureChange);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', gestureStart);
      el.removeEventListener('gesturechange', gestureChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drawPreview = (picture: CanvasImageSource, w: number, h: number) => {
    const to = previewCanvas.current;
    const context = to?.getContext('2d');
    if (!to || !context || !w || !h) return;
    context.drawImage(picture, 0, 0, w, h, 0, 0, to.width, to.height);
  };
  const hover = (time: number | null, comment: string | null = null) => {
    const before = hovered.current;
    hovered.current = time === null ? null : { time, comment };
    if ((before?.comment ?? null) !== comment) setSaid(comment);
    if (time !== null) {
      if (previewTime.current) previewTime.current.textContent = clock(time, (now.current.span ?? 0) < 60 || view.current.zoom > 4);
      const near = frames.current?.nearest(time);
      const tileSpan = (tileWidth(ratio, tall) / (width.current * view.current.zoom)) * (now.current.span ?? 0);
      // One further off is only shown while a closer one is coming.
      const picture = near && (!frames.current!.partial || Math.abs(near.time - time) <= tileSpan) ? near.picture : null;
      previewCanvas.current?.toggleAttribute('data-empty', !picture);
      if (picture) drawPreview(picture, picture.width, picture.height);
    }
    if (time === null || !touch) frames.current?.peek(time);
    schedule();
  };

  const fingers = useRef(new Map<number, number>());
  const xAt = (event: PointerEvent) => event.clientX - root.current!.getBoundingClientRect().left;
  const timeOf = (event: PointerEvent, whole = false) => timeAt(xAt(event), whole ? WHOLE : view.current, now.current.span!, width.current);
  const capture = (event: PointerEvent) => {
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture; the press still counts.
    }
  };
  const edgeFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(edgeFrame.current), []);
  /** A scrub or a stretch with the pointer at `x`. Held at the edge of a zoomed strip, it scrolls on. */
  const dragTo = (x: number) => {
    cancelAnimationFrame(edgeFrame.current);
    const active = drag.current;
    const { span: length } = now.current;
    if (!length || !active || active.kind === 'pinch' || active.kind === 'bar') return;
    const w = width.current;
    const over = active.whole ? 0 : x < 16 ? x - 16 : x > w - 16 ? x - (w - 16) : 0;
    const was = view.current.scroll;
    if (over !== 0 && view.current.zoom > 1) look(clampView({ zoom: view.current.zoom, scroll: was + clamp(over, -24, 24) * 0.6 }, length, w));
    const time = timeAt(clamp(x, 0, w), active.whole ? WHOLE : view.current, length, w);
    if (active.kind === 'stretch') {
      const back = active.edge === 'start' || (active.edge === 'new' && time < active.anchor);
      live.current = back ? { start: Math.min(time, active.anchor), end: active.anchor } : { start: active.anchor, end: Math.max(time, active.anchor) };
      range.current?.setAttribute('data-says', `${clock(live.current.start, true)} to ${clock(live.current.end, true)}`);
    }
    go(time);
    if (view.current.scroll !== was) edgeFrame.current = requestAnimationFrame(() => dragTo(x));
  };

  const down = (event: PointerEvent<HTMLElement>, edge?: 'start' | 'end', whole = false) => {
    const film = videoRef.current;
    if (!film || !now.current.span || event.button !== 0) return;
    capture(event);
    fingers.current.set(event.pointerId, xAt(event));
    if (fingers.current.size === 2) {
      // The first finger scrubbed as it landed: the film goes back to where it was.
      const first = drag.current;
      if (first?.kind === 'scrub') go(first.from);
      drag.current = { kind: 'pinch', resume: first?.kind === 'scrub' && first.resume };
      live.current = null;
      return;
    }
    if (fingers.current.size > 2) return;
    const resume = !film.paused;
    hovered.current = null;
    film.pause();
    frames.current?.hold(true);
    const writing = now.current.draft;
    if (edge && writing) {
      const end = writing.end ?? writing.start;
      drag.current = { kind: 'stretch', pointer: event.pointerId, edge, anchor: edge === 'start' ? end : writing.start, whole };
      live.current = { start: writing.start, end };
      return;
    }
    const time = timeOf(event, whole);
    if (event.shiftKey && now.current.onStretch) {
      drag.current = { kind: 'stretch', pointer: event.pointerId, edge: 'new', anchor: time, whole };
      live.current = { start: time, end: time };
    } else {
      drag.current = { kind: 'scrub', pointer: event.pointerId, resume, from: filmTime(film), whole };
      onScrub?.();
    }
    go(time);
  };

  const move = (event: PointerEvent<HTMLElement>, whole = false) => {
    const length = now.current.span;
    if (!length) return;
    const x = xAt(event);
    const active = drag.current;
    if (active?.kind === 'pinch' && fingers.current.has(event.pointerId)) {
      const others = [...fingers.current].filter(([id]) => id !== event.pointerId).map(([, at]) => at);
      const was = fingers.current.get(event.pointerId)!;
      const other = others[0] ?? x;
      fingers.current.set(event.pointerId, x);
      const middle = (x + other) / 2;
      const zoomed = zoomAt(view.current, Math.max(12, Math.abs(x - other)) / Math.max(12, Math.abs(was - other)), middle, length, width.current);
      look(clampView({ zoom: zoomed.zoom, scroll: zoomed.scroll - (x - was) / 2 }, length, width.current));
      return;
    }
    if (!active) {
      if (event.pointerType === 'mouse' || event.pointerType === 'pen') hover(timeOf(event, whole));
      return;
    }
    if (active.kind === 'pinch' || active.kind === 'bar' || active.pointer !== event.pointerId) return;
    dragTo(x);
  };

  const up = (event: PointerEvent<HTMLElement>) => {
    fingers.current.delete(event.pointerId);
    const active = drag.current;
    if (!active) return;
    if (active.kind === 'pinch') {
      if (fingers.current.size > 0) return;
      drag.current = null;
      frames.current?.hold(false);
      if (active.resume) void videoRef.current?.play().catch(() => {});
      schedule(true);
      return;
    }
    if (active.pointer !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(edgeFrame.current);
    range.current?.removeAttribute('data-says');
    const drawn = live.current;
    const film = videoRef.current;
    frames.current?.hold(false);
    if (active.kind === 'stretch' && drawn && event.type !== 'pointercancel') {
      const long = drawn.end - drawn.start >= STRETCH_MIN;
      if (long || active.edge !== 'new') now.current.onStretch?.(drawn.start, long ? drawn.end : null, active.edge === 'new' ? 'strip' : 'handle');
    }
    live.current = null;
    if (active.kind === 'scrub' && active.resume && film) void film.play().catch(() => {});
    say();
    schedule(true);
  };

  const gripKey = (event: KeyboardEvent, edge: 'start' | 'end') => {
    const way = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const length = now.current.span;
    if (!way || !draft || !length || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const by = way * (event.shiftKey ? 1 : Math.max(STRETCH_MIN, frames.current?.frameLength ?? 0));
    const end = draft.end ?? draft.start;
    const next = edge === 'start' ? { start: clamp(draft.start + by, 0, end), end } : { start: draft.start, end: clamp(end + by, draft.start, length) };
    onStretch?.(next.start, next.end - next.start >= STRETCH_MIN - 1e-6 ? next.end : null, 'handle');
  };

  const attach = (id: string) => (el: HTMLElement | null) => {
    if (el) markers.current.set(id, el);
    else markers.current.delete(id);
  };
  const shape = Math.min(PREVIEW / ratio, PREVIEW_TALL);
  const previewSize = { width: Math.round(shape * ratio), height: Math.round(shape) };
  const quoted = said === null ? undefined : sorted.find((one) => one.id === said);
  previewWidth.current = Math.max(previewSize.width, quoted ? PREVIEW : 0);

  const gripHeight = Math.max(height, 20);
  const near = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(near.current), []);
  const reach = (on: boolean, after: number) => {
    clearTimeout(near.current);
    near.current = setTimeout(() => box.current?.toggleAttribute('data-near', on), after);
  };
  const frameStrip = (
    <div ref={root} className={`relative w-full select-none ${shows ? SHORT_HIDES : 'hidden'}`} style={{ height: rulerHeight + height + foot }} data-film-strip={!shows ? 'none' : [bare, touch ? 'touch' : ''].filter(Boolean).join('-')}>
      <div
        ref={line ? undefined : strip}
        role="slider"
        tabIndex={line ? -1 : 0}
        aria-hidden={line || undefined}
        aria-label={`Timeline of ${name}`}
        aria-valuemin={0}
        aria-valuemax={span ?? 0}
        aria-valuenow={0}
        aria-disabled={span === null || undefined}
        className="absolute inset-x-0 top-0 cursor-pointer touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        style={{ height: rulerHeight + height }}
        onPointerDown={(event) => down(event)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => hover(null)}
        data-film-scrub=""
      >
        <div
          ref={ruler}
          className="pointer-events-none absolute inset-x-0 top-0 overflow-hidden text-[11px] leading-none text-muted-foreground tabular-nums [&>span]:before:absolute [&>span]:before:bottom-0.5 [&>span]:before:left-1 [&>span]:before:whitespace-nowrap [&>span]:before:content-[attr(data-label)]"
          style={{ height: rulerHeight - 3 }}
          aria-hidden="true"
        />
        <div className="absolute inset-x-0 bottom-0 overflow-hidden rounded-md bg-foreground/[0.07]" style={{ height }}>
          <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden="true" />
          {sorted.map((one) =>
            one.end ? (
              <span
                key={one.id}
                ref={attach(`${one.id}:range`)}
                className={`pointer-events-none absolute left-0 top-0 rounded-[3px] ${one.active ? 'h-full border-x-2 border-primary bg-primary/25' : one.sent !== undefined ? 'h-0.5 bg-primary/50' : 'h-[3px] bg-primary/80'}`}
                data-film-stretch={one.id}
              />
            ) : null,
          )}
          <span
            ref={range}
            style={{ display: 'none' }}
            className="pointer-events-none absolute left-0 top-0 h-full bg-primary/30 text-center text-[11px] font-medium leading-none text-white data-[says]:before:absolute data-[says]:before:bottom-1.5 data-[says]:before:left-1/2 data-[says]:before:-translate-x-1/2 data-[says]:before:whitespace-nowrap data-[says]:before:rounded data-[says]:before:bg-black/70 data-[says]:before:px-1.5 data-[says]:before:py-1 data-[says]:before:tabular-nums data-[says]:before:content-[attr(data-says)]"
            data-film-range=""
          />
        </div>
      </div>
      <span ref={hoverLine} className="pointer-events-none absolute left-0 w-px bg-foreground/60" style={{ top: rulerHeight, height, opacity: 0 }} aria-hidden="true" />
      <div ref={playhead} className="pointer-events-none absolute left-0 z-10 w-0" style={{ top: rulerHeight - 7, height: height + 7, visibility: span === null ? 'hidden' : undefined }} aria-hidden="true" data-film-playhead="">
        <span className="absolute -left-px inset-y-0 w-0.5 rounded-full bg-primary shadow-[0_0_0_0.5px_rgb(0_0_0/0.35)]" />
        <span className="absolute -left-[5px] top-0 size-2.5 rounded-full rounded-b-[3px] bg-primary" />
      </div>
      {draft && onStretch && span !== null && (['start', 'end'] as const).map((edge) => (
        <div
          key={edge}
          ref={(el) => { grips.current[edge] = el; }}
          role="slider"
          tabIndex={0}
          aria-label={edge === 'start' ? 'Start of the stretch' : 'End of the stretch'}
          aria-valuemin={0}
          aria-valuemax={span}
          aria-valuenow={edge === 'start' ? draft.start : (draft.end ?? draft.start)}
          aria-valuetext={spokenTime(edge === 'start' ? draft.start : (draft.end ?? draft.start))}
          className={`absolute left-0 z-10 w-3 cursor-ew-resize touch-none bg-primary outline-none before:absolute before:inset-y-0 after:absolute after:top-1/2 after:h-4 after:w-0.5 after:-translate-y-1/2 after:rounded-full after:bg-primary-foreground/80 focus-visible:ring-2 focus-visible:ring-ring ${touch ? 'before:w-11' : 'before:w-5'} ${edge === 'start' ? '-ml-3 rounded-l-md before:right-0 after:left-[5px]' : 'rounded-r-md before:left-0 after:left-[5px]'}`}
          style={{ top: rulerHeight - (gripHeight - height) / 2, height: gripHeight }}
          // The comment box keeps its focus while the stretch is drawn.
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => down(event, edge)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={(event) => gripKey(event, edge)}
          data-film-grip={edge}
        />
      ))}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20" style={{ height: rulerHeight + 2 }} role="group" aria-label="Comments on the timeline" data-video-rail="">
        {span !== null && sorted.map((one) => (
          <button
            key={one.id}
            ref={attach(one.id)}
            type="button"
            className={one.sent !== undefined ? `pointer-events-auto absolute bottom-0.5 left-0 -ml-1 size-2 rounded-full bg-primary shadow-[0_0_0_1.5px_rgb(20_20_22)] outline-none before:absolute hover:z-30 focus-visible:z-30 focus-visible:ring-2 focus-visible:ring-ring ${touch ? 'before:-inset-x-1 before:-inset-y-3' : 'before:-inset-1'} ${one.active ? 'z-20 outline-2 outline-offset-1 outline-white' : ''}` : `pointer-events-auto absolute bottom-0 left-0 z-10 flex size-5 items-center justify-center rounded-full rounded-bl-none border bg-primary text-[10px] font-semibold leading-none text-primary-foreground outline-none before:absolute focus-visible:z-30 focus-visible:ring-2 focus-visible:ring-ring hover:z-30 ${touch ? 'before:-inset-x-1 before:-inset-y-3' : 'before:-inset-0.5'} ${one.active ? 'z-20 border-white ring-2 ring-primary/50' : 'border-background'}`}
            onClick={() => onComment?.(one.id)}
            onPointerEnter={(event) => { if (event.pointerType !== 'touch') hover(one.time, one.id); }}
            onPointerLeave={() => hover(null)}
            aria-label={one.label}
            aria-current={one.active || undefined}
            data-video-dot={one.id}
          >
            {one.initial}
          </button>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 h-2" aria-hidden="true">
        <div
          ref={bar}
          className="absolute bottom-0 left-0 h-1 min-w-6 cursor-grab touch-none rounded-full bg-foreground/25 before:absolute before:inset-x-0 before:-inset-y-1 hover:bg-foreground/40"
          style={{ opacity: 0, pointerEvents: 'none' }}
          onPointerDown={(event) => {
            capture(event);
            drag.current = { kind: 'bar', pointer: event.pointerId, grab: event.clientX - event.currentTarget.getBoundingClientRect().left };
          }}
          onPointerMove={(event) => {
            if (drag.current?.kind !== 'bar' || !now.current.span) return;
            follow.current = false;
            const w = width.current;
            const { zoom } = view.current;
            const room = w - Math.max(BAR_MIN, w / zoom);
            look(clampView({ zoom, scroll: ((xAt(event) - drag.current.grab) / Math.max(1, room)) * w * (zoom - 1) }, now.current.span, w));
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
          data-film-scrollbar=""
        />
      </div>
      {!touch && (
        <div
          ref={preview}
          className={`pointer-events-none absolute left-0 z-30 overflow-hidden rounded-lg text-popover-foreground shadow-xl ring-1 ring-foreground/10 ${previewWidth.current > previewSize.width ? 'bg-black' : ''}`}
          style={{ bottom: '100%', marginBottom: line ? 12 : CONTROLS, width: previewWidth.current, opacity: 0 }}
          aria-hidden="true"
          data-film-preview=""
        >
          <canvas ref={previewCanvas} width={previewSize.width * 2} height={previewSize.height * 2} className="mx-auto block bg-black data-empty:hidden" style={previewSize} />
          <span className="flex items-baseline gap-2 bg-popover px-2 py-1.5 text-xs">
            <span ref={previewTime} className="font-medium tabular-nums" />
            {quoted?.text && <span className="line-clamp-2 min-w-0 break-words text-muted-foreground">{quoted.text}</span>}
            {quoted?.sent && <span className="ml-auto flex-none whitespace-nowrap text-muted-foreground/70">Sent</span>}
          </span>
        </div>
      )}
    </div>
  );
  if (!line) return frameStrip;
  return (
    <div
      ref={box}
      className="group/line h-9 w-full select-none"
      onPointerEnter={(event) => reach(true, event.pointerType === 'touch' ? 0 : NEAR_MS)}
      onPointerLeave={() => reach(false, SETTLE_MS)}
      data-film-line=""
      data-open={open ? '' : undefined}
    >
      <div
        className="invisible absolute inset-x-0 bottom-full origin-bottom translate-y-1.5 scale-y-90 rounded-t-xl bg-(--film-bar) pl-(--line-start) pr-(--line-end) pt-1 opacity-0 transition-[opacity,transform,visibility] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:translate-y-0 motion-reduce:scale-y-100 [[data-film-line]:has([data-film-rail]:focus-visible:not([data-pressed]))>&]:visible [[data-film-line]:has([data-film-rail]:focus-visible:not([data-pressed]))>&]:translate-y-0 [[data-film-line]:has([data-film-rail]:focus-visible:not([data-pressed]))>&]:scale-y-100 [[data-film-line]:has([data-film-rail]:focus-visible:not([data-pressed]))>&]:opacity-100 group-data-near/line:visible group-data-near/line:translate-y-0 group-data-near/line:scale-y-100 group-data-near/line:opacity-100 group-data-near/line:duration-200 group-data-open/line:visible group-data-open/line:translate-y-0 group-data-open/line:scale-y-100 group-data-open/line:opacity-100"
        data-film-grown=""
      >
        {frameStrip}
      </div>
      <div className="relative h-9">
      <div
        ref={strip}
        role="slider"
        tabIndex={0}
        aria-label={`Timeline of ${name}`}
        aria-valuemin={0}
        aria-valuemax={span ?? 0}
        aria-valuenow={0}
        aria-disabled={span === null || undefined}
        className="absolute inset-0 cursor-pointer touch-none rounded-full !outline-none"
        // A line the pointer took is not one the keyboard is on: Space after a scrub leaves the strip folded.
        onPointerDown={(event) => {
          event.currentTarget.dataset.pressed = '';
          down(event, undefined, true);
        }}
        onKeyDown={(event) => {
          if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') delete event.currentTarget.dataset.pressed;
        }}
        onBlur={(event) => void delete event.currentTarget.dataset.pressed}
        onPointerMove={(event) => move(event, true)}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => hover(null)}
        data-film-rail=""
      >
        <span className="pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 overflow-hidden rounded-full bg-white/25">
          <span ref={run} className="absolute inset-0 origin-left rounded-full bg-white" style={{ transform: 'scaleX(0)' }} />
          {sorted.map((one) => one.end && (one.sent === undefined || one.active) ? <span key={one.id} ref={attach(`${one.id}:part`)} className="absolute inset-y-0 left-0 bg-primary" /> : null)}
        </span>
        <span ref={knob} className="pointer-events-none absolute left-0 top-1/2 size-0" style={{ visibility: span === null ? 'hidden' : undefined }}>
          <span className="absolute -left-1.5 -top-1.5 size-3 rounded-full bg-white shadow-[0_0_0_0.5px_rgb(0_0_0/0.4),0_1px_3px_rgb(0_0_0/0.5)] [[data-film-rail]:focus-visible:not([data-pressed])_&]:ring-4 [[data-film-rail]:focus-visible:not([data-pressed])_&]:ring-white/40" />
        </span>
      </div>
      {span !== null && sorted.map((one) => one.sent !== undefined ? (
        // It lets the pointer through: many of them never keep a finger off the line.
        <span key={one.id} ref={attach(`${one.id}:dot`)} className="pointer-events-none absolute left-0 top-1/2 size-0" aria-hidden="true" data-film-dot-sent={one.id}>
          <span className={`absolute rounded-full bg-primary shadow-[0_0_0_1.5px_rgb(20_20_22)] ${one.active ? '-left-1 -top-1 size-2 outline-2 outline-white' : '-left-[2.5px] -top-[2.5px] size-[5px]'}`} />
        </span>
      ) : (
        <button
          key={one.id}
          ref={attach(`${one.id}:dot`)}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className={`absolute left-0 top-1/2 size-0 outline-none before:absolute ${touch ? 'before:-inset-4' : 'before:-inset-2'}`}
          onClick={() => onComment?.(one.id)}
          onPointerEnter={(event) => { if (event.pointerType !== 'touch') hover(one.time, one.id); }}
          onPointerLeave={() => hover(null)}
          data-film-dot={one.id}
        >
          <span className={`absolute rounded-full bg-primary shadow-[0_0_0_2px_rgb(20_20_22)] ${one.active ? '-left-[6px] -top-[6px] size-3 outline-2 outline-white' : '-left-1 -top-1 size-2'}`} />
        </button>
      ))}
      </div>
    </div>
  );
}

function stretchTo(el: HTMLElement, start: number, end: number, view: StripView, span: number, width: number): void {
  const from = clamp(xOf(start, view, span, width), -4, width + 4);
  const to = clamp(xOf(end, view, span, width), -4, width + 4);
  el.style.transform = `translateX(${from}px)`;
  el.style.width = `${Math.max(0, to - from)}px`;
}
