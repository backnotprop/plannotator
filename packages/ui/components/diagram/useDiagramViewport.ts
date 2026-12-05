import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ScreenRect } from '../../utils/diagram-projection';
import { DOUBLE_TAP_ZOOM } from '../imageZoom';
import {
  CAMERA_EASE_MS,
  clampView,
  COAST_CATCH_SPEED,
  coast,
  easeOutCubic,
  interpolateView,
  inSight,
  keepSlack,
  NO_SLACK,
  overshoot,
  panWithin,
  prefersReducedMotion,
  releaseVelocity,
  viewForBox,
  type CameraBox,
  type CameraSlack,
  type PanSample,
} from './diagramCamera';

/**
 * The canvas viewport: a translate plus a scale on the wrapper around the
 * rendered svg (zoom, pan and fit are the primary interaction). Every
 * constant below is a design constant with its reason, never a cap on what
 * a person may do with the diagram.
 */

/** Zoom range. Below 0.1 a 1000px diagram is a 100px smudge and the rings
 * collapse onto each other; above 8 a node label is a screenful. The
 * range keeps the render legible and the transform finite. */
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;
/** One key press or one corner-control click. 1.25 needs four presses to
 * double, which is fine-grained enough to land on a node. */
export const ZOOM_STEP = 1.25;
/** The canvas's old wheel-zoom gain (factor = exp(-deltaY * sensitivity)). Kept for importers; the canvas now zooms
 * with the image viewer's gain and cap (`diagramCamera.wheelIntent`). */
export const WHEEL_ZOOM_SENSITIVITY = 0.002;
/** A wheel that stops this long has ended: a drawing pushed past a bound springs back, and the view is committed. */
export const WHEEL_SETTLE_MS = 140;
/** A drawing let go past a bound springs back this fast. */
export const SPRING_BACK_MS = 220;
/** The distance a pointer must travel before a press becomes a pan. Under
 * it, releasing is a click on the part beneath (the pinpoint). */
export const DRAG_THRESHOLD_PX = 4;
/** The same threshold for a finger, which wobbles more than a mouse: a tap
 * that drifts a few pixels must still be a tap. */
export const TOUCH_DRAG_THRESHOLD_PX = 10;
/** Fit leaves this much air on every side of the host so the outermost
 * node and its ring never touch the edge; the badge (a 20px disc at the
 * node's top-right corner) stays inside it. */
export const FIT_PADDING_PX = 24;

export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export interface ContentSize {
  readonly width: number;
  readonly height: number;
}

const IDENTITY: Viewport = { x: 0, y: 0, scale: 1 };

function clampScale(scale: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

/** The zoom strip over the host, from its measured rect: its left and right
 * edges from the host's left, and `height`, from its top to the host's
 * bottom (the strip's height plus its margin). */
export interface ControlsBand {
  readonly left: number;
  readonly right: number;
  readonly height: number;
}

/** Room an inline host adds to the bottom of its box so the zoom strip never
 * covers the drawing at rest. `px`: what the host has added (0 at first).
 * `onChange`: asks the host for another amount. */
export interface ControlsReserve {
  readonly px: number;
  readonly onChange: (px: number) => void;
}

/**
 * Fit `content` in a host of size `host` (its box without any reserve). With
 * `controls`, a fitted drawing that would reach the strip gets room under it:
 * `reserve` is how much the box grows (at most the strip's band, and only as
 * far as the drawing needs), and the drawing, at the same scale, is centred
 * in the area above the strip. A drawing clear of the strip is placed as
 * without `controls`, with no reserve.
 */
export function fitInHost(
  host: ContentSize,
  content: ContentSize,
  fitMaxScale: number,
  controls: ControlsBand | null,
): { readonly viewport: Viewport; readonly reserve: number } {
  const availableWidth = Math.max(1, host.width - FIT_PADDING_PX * 2);
  const availableHeight = Math.max(1, host.height - FIT_PADDING_PX * 2);
  const scale = clampScale(Math.min(fitMaxScale, availableWidth / content.width, availableHeight / content.height));
  const width = content.width * scale;
  const height = content.height * scale;
  const x = (host.width - width) / 2;
  const y = (host.height - height) / 2;
  const reaches =
    controls !== null && x < controls.right && x + width > controls.left && y + height > host.height - controls.height;
  if (!reaches) return { viewport: { x, y, scale }, reserve: 0 };
  // Whole pixels, so a box grown by it measures the same next time (no resize after resize).
  const reserve = Math.ceil(Math.min(controls.height, Math.max(0, height + FIT_PADDING_PX * 2 + controls.height - host.height)));
  const above = host.height + reserve - controls.height;
  return { viewport: { x, y: (above - height) / 2, scale }, reserve };
}

/** Opt-in Fit for a host whose box hugs the drawing: fit its width, not the whole box (`fitWidthInHost`). */
export interface FitWidth {
  /** Air at the top and at each side, px. */
  readonly pad: number;
  /** Air at the bottom, px: where the host's controls stand. */
  readonly bottom: number;
  /** The largest scale Fit may choose. */
  readonly maxScale: number;
}

/**
 * Fit `content` to the width of `host` less `pad` at each side (at most `maxScale`). It is centred across, and down
 * in the room between `pad` and `bottom`; a drawing taller than that room starts at its top and the rest is a pan away.
 * `whole`: also fit its height in that room, so all of it shows (Fit, after the first view).
 */
export function fitWidthInHost(host: ContentSize, content: ContentSize, fit: FitWidth, whole = false): Viewport {
  const room = host.height - fit.pad - fit.bottom;
  const across = Math.max(1, host.width - fit.pad * 2) / content.width;
  const scale = clampScale(Math.min(fit.maxScale, across, whole ? Math.max(1, room) / content.height : Infinity));
  const height = content.height * scale;
  return { x: (host.width - content.width * scale) / 2, y: fit.pad + Math.max(0, (room - height) / 2), scale };
}

/** With `commitAtRest`, React hears of a moving camera this long after its last move at the latest (a drag held still). */
export const CAMERA_REST_MS = 150;

/** The transform that shows `view`. */
export function viewTransform(view: Viewport): string {
  return `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}

/**
 * Opt-in: how the camera reaches the screen. Absent: React state on every move (a host renders the transform), as
 * before.
 */
export interface ViewportMotion {
  /** The element the transform is written to, straight from the input handler, with no React render. Nothing else is
   * written (a CSS variable on the host would restyle everything under it on every move). */
  readonly wrapperRef: RefObject<HTMLElement | null>;
  /** React's `viewport` changes only when the camera rests (a drag let go, a wheel stopped, an ease or a coast ended),
   * not on every move: the host's overlays follow it through `subscribe`. */
  readonly commitAtRest?: boolean;
}

export interface DiagramCamera {
  /** The view React last rendered with (with `commitAtRest`, the view at the last rest). */
  readonly viewport: Viewport;
  /** The view on screen now. */
  readonly view: () => Viewport;
  /** Fit, eased (the control, `0`, a double click on empty space). */
  readonly fit: () => void;
  /** A hand-made zoom about a client point (default: the centre), at once. */
  readonly zoomBy: (factor: number, clientX?: number, clientY?: number) => void;
  /** A program-made zoom step about the centre (the buttons, `+` and `-`), eased. Steps pressed while one eases build
   * on where it is going. */
  readonly zoomStep: (factor: number) => void;
  readonly toggleZoom: (clientX: number, clientY: number) => void;
  /** A hand-made pan, 1:1, with resistance past the bounds. */
  readonly panBy: (dx: number, dy: number) => void;
  /** A program-made pan (an arrow key), eased, inside the bounds. */
  readonly panStep: (dx: number, dy: number) => void;
  readonly nudgeBy: (dx: number, dy: number) => () => boolean;
  /** Eased. */
  readonly panIntoView: (rect: ScreenRect) => void;
  /** Shows a box of the drawing (its units) at a readable size, eased (`viewForBox`). */
  readonly zoomToBox: (box: CameraBox) => void;
  /** New input: an ease, a coast or a wheel's pending settle stops where it is. Says which it stopped, if any (a coast
   * in its slow tail, which looks still, counts as none). */
  readonly interrupt: () => 'ease' | 'coast' | 'wheel' | null;
  /** The hand let go of a pan: past a bound it springs back, else a throw coasts; at rest otherwise. `at`: the lift's
   * own time (the pointer event's `timeStamp`, the samples' clock); absent, now. */
  readonly release: (samples: readonly PanSample[], at?: number) => void;
  /** A wheel's pan or zoom, at once; the wheel's end (a pause) springs a drawing past a bound back. */
  readonly wheelPan: (dx: number, dy: number) => void;
  readonly wheelZoom: (factor: number, clientX: number, clientY: number) => void;
  /** Tells `listener` of every view shown, as it is shown. Returns the unsubscribe. */
  readonly subscribe: (listener: (view: Viewport) => void) => () => void;
}

function sizesKey(content: ContentSize | null, frame: ContentSize | null): string {
  return content && frame ? `${content.width} ${content.height} ${frame.width} ${frame.height}` : '';
}

function sameView(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.scale - b.scale) < 1e-6;
}

export function useDiagramViewport(
  hostRef: RefObject<HTMLElement | null>,
  content: ContentSize | null,
  /** The largest scale Fit may choose (zoom keeps the full range). Default: no limit below `ZOOM_MAX`. */
  fitMaxScale: number = ZOOM_MAX,
  /** Opt-in: keep the drawing clear of this strip at rest by growing the host's box (`fitInHost`). */
  keepClear?: { readonly stripRef: RefObject<HTMLElement | null>; readonly reserve: ControlsReserve },
  /** Opt-in: Fit fits the host's width (`fitWidthInHost`). Absent: the whole drawing in the box, as before. */
  fitWidth?: FitWidth,
  /** Opt-in: write the transform straight to an element, and commit to React only at rest (`ViewportMotion`). */
  motion?: ViewportMotion,
): DiagramCamera {
  const [viewport, setViewportState] = useState<Viewport>(IDENTITY);
  // The view on screen. React's `viewport` follows it on every move, or with `commitAtRest` once it rests.
  const liveRef = useRef<Viewport>(IDENTITY);
  // Counts every move of the view, so `nudgeBy`'s undo can tell whether anything moved it since.
  const movesRef = useRef(0);
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const listenersRef = useRef(new Set<(view: Viewport) => void>());
  const restTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // An ease under way (where it is going, so a step pressed meanwhile builds on it) or a coast, each with the window
  // whose frame it waits on: an unmount's cleanup runs after React has let go of the host, so the window is kept here.
  const easeRef = useRef<{ frame: number; to: Viewport; win: Window } | null>(null);
  const coastRef = useRef<{ frame: number; win: Window; speed: number } | null>(null);
  // The host's size, as last measured (a resize, a fit): the bounds are judged against it without a layout per move.
  const frameRef = useRef<ContentSize | null>(null);

  const write = useCallback((view: Viewport) => {
    const wrapper = motionRef.current?.wrapperRef.current;
    if (wrapper) wrapper.style.transform = viewTransform(view);
  }, []);
  // After every render too: a host that renders the wrapper again finds the camera where it is.
  useLayoutEffect(() => write(liveRef.current));

  const commit = useCallback(() => {
    clearTimeout(restTimer.current);
    restTimer.current = undefined;
    setViewportState(liveRef.current);
  }, []);
  const commitLater = useCallback(() => {
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(commit, CAMERA_REST_MS);
  }, [commit]);

  const contentRef = useRef(content);
  contentRef.current = content;
  const frameSize = useCallback((): ContentSize | null => {
    if (frameRef.current) return frameRef.current;
    const rect = hostRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0 ? (frameRef.current = { width: rect.width, height: rect.height }) : null;
  }, [hostRef]);
  // Room past the bounds a program-made move left the view (`CameraSlack`).
  const slackRef = useRef<CameraSlack>(NO_SLACK);
  // A hand is moving the camera (a drag, a pinch, a wheel): from its first move until it lets go (`release`, `settle`).
  const handRef = useRef(false);
  // The drawing's and the frame's sizes the view was last placed or kept for (`sizesKey`).
  const sizedRef = useRef('');
  // The nudge of a note that is open (`nudgeBy`), until its undo runs: the one place a rest is not held to `inSight`.
  const nudgeRef = useRef<object | null>(null);
  /** Where the camera may rest: never with less of the drawing in the frame than `inSight` keeps (slack a reveal left can
   * grow past that through a zoom), unless a note's nudge has it. As is without a laid-out host and a drawing. */
  const sighted = useCallback((view: Viewport): Viewport => {
    const size = contentRef.current;
    const frame = frameSize();
    return size && frame && !nudgeRef.current ? inSight(view, size, frame) : view;
  }, [frameSize]);

  /**
   * Puts `next` on screen now; React hears of it now, or with `commitAtRest` at rest (`rest`: this move is a rest).
   * `slack`: `'keep'` for the hand's moves and what carries them on (a coast, a spring back), which only use up the
   * slack a program left; absent for a program-made move, which leaves as slack how far past the bounds it put the view
   * (only a reveal or a note goes past them: a reveal only as far as `seen` allows). A rest is held in sight (`sighted`).
   */
  const setViewport = useCallback((view: Viewport, rest = false, slack?: 'keep') => {
    const next = rest ? sighted(view) : view;
    const size = contentRef.current;
    const frame = frameSize();
    slackRef.current = !size || !frame ? NO_SLACK
      : slack === 'keep' ? keepSlack(slackRef.current, next, size, frame) : overshoot(next, size, frame);
    movesRef.current++;
    liveRef.current = next;
    write(next);
    for (const listener of listenersRef.current) listener(next);
    if (!motionRef.current?.commitAtRest || rest) commit();
    else commitLater();
  }, [commit, commitLater, frameSize, sighted, write]);

  /** Cancels an ease's or a coast's next frame. What was under way, if anything. */
  const cancelFrames = useCallback((): 'ease' | 'coast' | null => {
    const ease = easeRef.current;
    const glide = coastRef.current;
    if (ease) ease.win.cancelAnimationFrame(ease.frame);
    if (glide) glide.win.cancelAnimationFrame(glide.frame);
    easeRef.current = null;
    coastRef.current = null;
    return glide ? 'coast' : ease ? 'ease' : null;
  }, []);
  /** Stops an ease, a coast or a wheel's pending settle where it is. What it stopped, if anything: a coast in its slow
   * tail (at most `COAST_CATCH_SPEED`), which looks still, counts as nothing. */
  const stopMotion = useCallback((): 'ease' | 'coast' | 'wheel' | null => {
    const speed = coastRef.current?.speed ?? 0;
    const stopped = cancelFrames();
    const settling = settleTimer.current !== undefined;
    clearTimeout(settleTimer.current);
    settleTimer.current = undefined;
    if (stopped && motionRef.current?.commitAtRest) commitLater();
    if (stopped === 'coast' && speed <= COAST_CATCH_SPEED) return null;
    return stopped ?? (settling ? 'wheel' : null);
  }, [cancelFrames, commitLater]);
  // Unmounted: no frame, no settle and no commit runs after.
  useEffect(() => () => {
    cancelFrames();
    clearTimeout(settleTimer.current);
    clearTimeout(restTimer.current);
    settleTimer.current = undefined;
    restTimer.current = undefined;
  }, [cancelFrames]);

  /** `view` inside the bounds; as is without a laid-out host and a drawing (happy-dom, a hidden tab). */
  const bounded = useCallback((view: Viewport): Viewport => {
    const size = contentRef.current;
    const frame = frameSize();
    return size && frame ? clampView(view, size, frame) : view;
  }, [frameSize]);
  /** A program-made move that may leave slack, held back so the drawing stays in sight (`inSight`). */
  const seen = useCallback((view: Viewport): Viewport => {
    const size = contentRef.current;
    const frame = frameSize();
    return size && frame ? inSight(view, size, frame) : view;
  }, [frameSize]);

  /** A program-made move: eased to `target`, or at once under reduced motion. `slack`: `'keep'` for a spring back, the
   * end of the hand's own gesture (`setViewport`). */
  const easeTo = useCallback((target: Viewport, duration = CAMERA_EASE_MS, slack?: 'keep') => {
    stopMotion();
    handRef.current = false;
    const from = liveRef.current;
    const view = hostRef.current?.ownerDocument.defaultView;
    if (!view || typeof view.requestAnimationFrame !== 'function' || prefersReducedMotion(view) || sameView(from, target)) {
      setViewport(target, true, slack);
      return;
    }
    const start = view.performance.now();
    const step = (time: number) => {
      const elapsed = time - start;
      if (elapsed >= duration) {
        easeRef.current = null;
        setViewport(target, true, slack);
        return;
      }
      setViewport(interpolateView(from, target, easeOutCubic(elapsed / duration)), false, slack);
      easeRef.current = { frame: view.requestAnimationFrame(step), to: target, win: view };
    };
    easeRef.current = { frame: view.requestAnimationFrame(step), to: target, win: view };
  }, [hostRef, setViewport, stopMotion]);
  /** Where the camera is going: an ease's end, else where it is. */
  const base = () => easeRef.current?.to ?? liveRef.current;
  const fitMaxRef = useRef(fitMaxScale);
  fitMaxRef.current = fitMaxScale;
  const keepClearRef = useRef(keepClear);
  keepClearRef.current = keepClear;
  const fitWidthRef = useRef(fitWidth);
  fitWidthRef.current = fitWidth;
  const fitWidthKey = fitWidth && `${fitWidth.pad} ${fitWidth.bottom} ${fitWidth.maxScale}`;
  // Whether the person zoomed or panned since the last fit. While true, a
  // new render (the draft preview) or a host resize (the Source pane
  // opening, the window) keeps their view; a fit (the key, the control, a
  // first arrival) clears it.
  const adjustedRef = useRef(false);
  // With `fitWidth`: the first view fits the width; once the person asks for Fit (the control, 0, a double tap), Fit
  // shows the whole drawing, and keeps doing so when the host resizes.
  const wholeRef = useRef(false);

  // `eased`: the person asked for it (Fit); a first arrival or a resize lands at once.
  const refit = useCallback((eased = false) => {
    const host = hostRef.current;
    const size = contentRef.current;
    const place = (next: Viewport) => {
      if (eased) easeTo(next);
      else {
        stopMotion();
        setViewport(next, true);
      }
    };
    if (host === null || size === null || size.width <= 0 || size.height <= 0) {
      place(IDENTITY);
      return;
    }
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      // No layout (a hidden tab, happy-dom): identity until a size arrives.
      frameRef.current = null;
      place(IDENTITY);
      return;
    }
    frameRef.current = { width: rect.width, height: rect.height };
    sizedRef.current = sizesKey(size, frameRef.current);
    const byWidth = fitWidthRef.current;
    if (byWidth !== undefined) {
      adjustedRef.current = false;
      place(fitWidthInHost({ width: rect.width, height: rect.height }, size, byWidth, wholeRef.current));
      return;
    }
    const keep = keepClearRef.current;
    const strip = keep?.stripRef.current?.getBoundingClientRect();
    const controls =
      keep !== undefined && strip !== undefined && strip.width > 0 && strip.height > 0
        ? { left: strip.left - rect.left, right: strip.right - rect.left, height: rect.bottom - strip.top }
        : null;
    // The box as the host sized it: the reserve it added for the strip is taken off again, so the reserve is decided
    // the same way every time (a box grown for the strip does not then find the strip clear and shrink back).
    const applied = keep?.reserve.px ?? 0;
    const { viewport: next, reserve } = fitInHost(
      { width: rect.width, height: Math.max(1, rect.height - applied) },
      size,
      fitMaxRef.current,
      controls,
    );
    adjustedRef.current = false;
    place(next);
    if (keep !== undefined && reserve !== applied) keep.reserve.onChange(reserve);
  }, [easeTo, hostRef, setViewport, stopMotion]);

  const fit = useCallback(() => {
    wholeRef.current = true;
    refit(true);
  }, [refit]);

  // Fit on arrival and on every new content size (a first render, a
  // re-render with a different bounding box) and on host resize (the
  // Source pane opening, the window), unless the person has zoomed or
  // panned since the last fit: then their view stands until they fit again. A new size gives no slack: if it leaves the
  // view past a bound, the view springs back inside (at once under reduced motion or in a hidden page); while a hand is
  // on it, its letting go does that.
  useEffect(() => {
    const keepView = () => {
      // Only a new size: a render of the same drawing (a comment arriving) keeps a reveal's slack.
      const size = contentRef.current;
      const frame = frameSize();
      const sizes = sizesKey(size, frame);
      if (sizes === sizedRef.current) return;
      sizedRef.current = sizes;
      slackRef.current = NO_SLACK;
      if (handRef.current || settleTimer.current !== undefined) return;
      // Where an ease is going, else where the camera is.
      const from = easeRef.current?.to ?? liveRef.current;
      const target = bounded(from);
      if (target === from) return;
      if (hostRef.current?.ownerDocument.visibilityState !== 'hidden') {
        easeTo(target, SPRING_BACK_MS, 'keep');
        return;
      }
      stopMotion();
      setViewport(target, true, 'keep');
    };
    if (!adjustedRef.current) refit();
    else keepView();
    const host = hostRef.current;
    if (host === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      frameRef.current = null;
      if (!adjustedRef.current) refit();
      else keepView();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [refit, bounded, easeTo, setViewport, stopMotion, frameSize, hostRef, content, fitMaxScale, fitWidthKey]);

  // `from` zoomed by `factor` about a client point (default: the host's centre), so the part under the pointer stays
  // under it.
  const zoomed = useCallback((from: Viewport, factor: number, clientX?: number, clientY?: number): Viewport => {
    const scale = clampScale(from.scale * factor);
    if (scale === from.scale) return from;
    const rect = hostRef.current?.getBoundingClientRect();
    const px = clientX !== undefined && rect ? clientX - rect.left : (rect?.width ?? 0) / 2;
    const py = clientY !== undefined && rect ? clientY - rect.top : (rect?.height ?? 0) / 2;
    const ratio = scale / from.scale;
    return { x: px - (px - from.x) * ratio, y: py - (py - from.y) * ratio, scale };
  }, [hostRef]);

  const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
    stopMotion();
    adjustedRef.current = true;
    handRef.current = true;
    const next = zoomed(liveRef.current, factor, clientX, clientY);
    if (next !== liveRef.current) setViewport(next, false, 'keep');
  }, [setViewport, stopMotion, zoomed]);

  const zoomStep = useCallback((factor: number) => {
    adjustedRef.current = true;
    easeTo(bounded(zoomed(base(), factor)));
  }, [bounded, easeTo, zoomed]);

  // A double tap: from Fit it zooms in about the finger (the image viewer's
  // step, twice the Fit scale); from any zoom or pan it goes back to Fit.
  const toggleZoom = useCallback(
    (clientX: number, clientY: number) => {
      if (adjustedRef.current) {
        fit();
        return;
      }
      adjustedRef.current = true;
      easeTo(bounded(zoomed(base(), DOUBLE_TAP_ZOOM, clientX, clientY)));
    },
    [bounded, easeTo, fit, zoomed],
  );

  const panBy = useCallback((dx: number, dy: number) => {
    stopMotion();
    adjustedRef.current = true;
    handRef.current = true;
    const size = contentRef.current;
    const frame = frameSize();
    const current = liveRef.current;
    setViewport(size && frame ? panWithin(current, dx, dy, size, frame, slackRef.current) : { ...current, x: current.x + dx, y: current.y + dy }, false, 'keep');
  }, [frameSize, setViewport, stopMotion]);

  const panStep = useCallback((dx: number, dy: number) => {
    adjustedRef.current = true;
    const from = base();
    easeTo(bounded({ ...from, x: from.x + dx, y: from.y + dy }));
  }, [bounded, easeTo]);

  // A move made for the person, not by them (a note making room): a resize still refits, and a double tap still zooms
  // in. It is instant, and goes the whole way: the note asks only for what shows its part beside it, so it is not held
  // back (`inSight`), which would leave some of the part under the note and the note asking again; nor is a rest while
  // the note is open. The returned undo (the note closing) moves the view back and says so, unless something has moved
  // it since.
  const nudgeBy = useCallback((dx: number, dy: number) => {
    stopMotion();
    const current = liveRef.current;
    const nudge = {};
    nudgeRef.current = nudge;
    setViewport({ ...current, x: current.x + dx, y: current.y + dy }, true);
    const at = movesRef.current;
    return () => {
      if (nudgeRef.current === nudge) nudgeRef.current = null;
      if (movesRef.current !== at) return false;
      setViewport(current, true);
      return true;
    };
  }, [setViewport, stopMotion]);

  const panIntoView = useCallback(
    (target: ScreenRect) => {
      const host = hostRef.current;
      if (host === null) return;
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const inside =
        target.left >= 0 &&
        target.top >= 0 &&
        target.left + target.width <= rect.width &&
        target.top + target.height <= rect.height;
      if (inside) return;
      const dx = rect.width / 2 - (target.left + target.width / 2);
      const dy = rect.height / 2 - (target.top + target.height / 2);
      const current = liveRef.current;
      easeTo(seen({ ...current, x: current.x + dx, y: current.y + dy }));
    },
    [easeTo, hostRef, seen],
  );

  const zoomToBox = useCallback((box: CameraBox) => {
    const frame = frameSize();
    if (!frame) return;
    adjustedRef.current = true;
    easeTo(bounded(viewForBox(box, frame, ZOOM_MAX)));
  }, [bounded, easeTo, frameSize]);

  /** Where the camera comes to rest from `view` when the hand lets go: inside the bounds, or the slack a program left,
   * and in sight (`sighted`). */
  const rested = useCallback((view: Viewport): Viewport => {
    const size = contentRef.current;
    const frame = frameSize();
    return size && frame ? sighted(clampView(view, size, frame, slackRef.current)) : view;
  }, [frameSize, sighted]);

  // The end of a wheel (or a pinch's last finger): a drawing past a bound springs back; else the camera rests here.
  const settle = useCallback(() => {
    clearTimeout(settleTimer.current);
    settleTimer.current = undefined;
    handRef.current = false;
    const target = rested(liveRef.current);
    if (target !== liveRef.current) easeTo(target, SPRING_BACK_MS, 'keep');
    else if (motionRef.current?.commitAtRest) commit();
  }, [commit, easeTo, rested]);

  const wheelPan = useCallback((dx: number, dy: number) => {
    panBy(dx, dy);
    settleTimer.current = setTimeout(settle, WHEEL_SETTLE_MS);
  }, [panBy, settle]);

  const wheelZoom = useCallback((factor: number, clientX: number, clientY: number) => {
    zoomBy(factor, clientX, clientY);
    settleTimer.current = setTimeout(settle, WHEEL_SETTLE_MS);
  }, [settle, zoomBy]);

  const release = useCallback((samples: readonly PanSample[], at?: number) => {
    stopMotion();
    handRef.current = false;
    const size = contentRef.current;
    const frame = frameSize();
    const view = hostRef.current?.ownerDocument.defaultView;
    if (!size || !frame || !view) {
      if (motionRef.current?.commitAtRest) commit();
      return;
    }
    const target = rested(liveRef.current);
    if (target !== liveRef.current) {
      easeTo(target, SPRING_BACK_MS, 'keep');
      return;
    }
    // Judged at the lift's own time, not the handler's: on a busy page the handler runs late, and a flick still coasts.
    let velocity = releaseVelocity(samples, at ?? view.performance.now(), frame.width);
    if ((velocity.vx === 0 && velocity.vy === 0) || prefersReducedMotion(view) || typeof view.requestAnimationFrame !== 'function') {
      if (motionRef.current?.commitAtRest) commit();
      return;
    }
    // From the hand's last move, so the coast's first frame carries on from it without a still frame between.
    let last = samples[samples.length - 1]?.t ?? view.performance.now();
    const step = (time: number) => {
      // A frame late by more than a few (a busy page) is not a reason to leap.
      const dt = Math.min(64, Math.max(0, time - last));
      last = time;
      const next = coast(liveRef.current, velocity, dt, size, frame, slackRef.current);
      velocity = next;
      if (next.done) {
        coastRef.current = null;
        setViewport(next.view, true, 'keep');
        return;
      }
      setViewport(next.view, false, 'keep');
      coastRef.current = { frame: view.requestAnimationFrame(step), win: view, speed: Math.hypot(next.vx, next.vy) };
    };
    coastRef.current = { frame: view.requestAnimationFrame(step), win: view, speed: Math.hypot(velocity.vx, velocity.vy) };
  }, [commit, easeTo, frameSize, hostRef, rested, setViewport, stopMotion]);

  const subscribe = useCallback((listener: (view: Viewport) => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const view = useCallback(() => liveRef.current, []);

  return {
    viewport, view, fit, zoomBy, zoomStep, toggleZoom, panBy, panStep, nudgeBy, panIntoView, zoomToBox,
    interrupt: stopMotion, release, wheelPan, wheelZoom, subscribe,
  };
}
