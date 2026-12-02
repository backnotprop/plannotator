import { WHEEL_LATCH_MS, wheelTravel, wheelZoomFactor } from '../imageZoom';

/**
 * How the diagram canvas's camera moves, as pure functions (`useDiagramViewport` runs them): what a wheel means, how
 * far the drawing may be pushed, how a program-made move eases, how a released pan coasts, and where a double click
 * zooms. Hand-made moves (a drag, a wheel, a pinch) are applied 1:1 and never eased.
 */

export interface CameraView {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export interface CameraSize {
  readonly width: number;
  readonly height: number;
}

/** What a wheel over the canvas means. `always`: a canvas that owns the screen (the pop-out, a diagram file).
 * `modifier`: a canvas inline in a scrolling page. */
export type CameraWheelMode = 'always' | 'modifier';

export type WheelIntent =
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  /** Not the canvas's: the page scrolls (nothing is prevented). */
  | { readonly kind: 'page' };

export interface WheelLike {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

/** A travel under this (a trackpad coming to rest) is no move at all. */
const WHEEL_DEAD_PX = 0.1;

/**
 * A pinch (browsers send it as a wheel with `ctrlKey`) and Ctrl/Cmd+wheel zoom about the pointer, everywhere. The
 * zoom's gain is the image viewer's (`wheelZoomFactor`): 0.01 per pixel, each event capped at 25 px, so a pinch's many
 * small events cover the range (twenty 4 px events: x2.2) and a mouse notch with Ctrl (100 px) is one step of x1.28,
 * never a jump. Otherwise, on a canvas that owns the screen, a two-finger scroll or a plain wheel pans on both axes
 * (Shift turns a mouse wheel sideways). Inline in a page, a mostly vertical wheel is the page's scroll, and a mostly
 * horizontal swipe pans the drawing.
 */
export function wheelIntent(event: WheelLike, mode: CameraWheelMode, pageHeight: number): WheelIntent {
  const { dx, dy } = wheelTravel(event, pageHeight);
  if (event.ctrlKey || event.metaKey) {
    return Math.abs(dy) < WHEEL_DEAD_PX ? { kind: 'page' } : { kind: 'zoom', factor: wheelZoomFactor(dy) };
  }
  if (mode === 'modifier') {
    return Math.abs(dx) > Math.abs(dy) && Math.abs(dx) >= WHEEL_DEAD_PX ? { kind: 'pan', dx: -dx, dy: 0 } : { kind: 'page' };
  }
  if (Math.abs(dx) < WHEEL_DEAD_PX && Math.abs(dy) < WHEEL_DEAD_PX) return { kind: 'page' };
  return { kind: 'pan', dx: -dx, dy: -dy };
}

/** What a wheel gesture over an inline canvas started as, kept until `until`: `WHEEL_LATCH_MS` after its last event
 * that agreed with it. `against`: a run of events clearly the other way (how many, and when the run began). `passive`:
 * its last event could not be held (`cancelable` false). */
export interface WheelLatch {
  readonly kind: 'page' | 'pan';
  readonly until: number;
  readonly against?: { readonly count: number; readonly since: number };
  readonly passive?: boolean;
}

/** An event is clearly the other way when its main axis is at least this many times the other… */
const WHEEL_CLEAR_RATIO = 2;
/** …and a run of such events this long (in events, or in ms from its first) switches the latch. */
export const WHEEL_SWITCH_EVENTS = 3;
export const WHEEL_SWITCH_MS = 80;

/**
 * `wheelIntent`, with one wheel gesture keeping the meaning it started with (the image viewer's `WHEEL_LATCH_MS`). Inline
 * (`modifier`), a gesture that started as the page's scroll stays the page's, so a slightly diagonal two-finger scroll
 * never nudges the drawing sideways; one that started as a sideways pan stays a pan (its vertical drift moves nothing).
 * Only events that agree with the latch renew it, so it lapses `WHEEL_LATCH_MS` after the gesture stops going its way;
 * and a run of events clearly the other way (`WHEEL_SWITCH_EVENTS` of them, or `WHEEL_SWITCH_MS`) switches it at once:
 * a page scroll's long momentum tail never holds a sideways swipe, and a pan's never holds a page scroll.
 * An inline event the page may not be stopped from scrolling with (`cancelable` false: the browser already scrolls the
 * page) is the page's, and one that starts a gesture makes the gesture the page's. An event that can be held after ones
 * that could not starts a new gesture, judged afresh: Chrome lets no event of a gesture be held once its first was left
 * to the page, so a swipe just after a page scroll's momentum is never judged by the scroll (it would neither pan nor
 * scroll). A pinch and Ctrl/Cmd+wheel zoom whatever the gesture was. A canvas that owns the screen keeps the per-event
 * rule, cancelable or not.
 */
export function latchedWheelIntent(
  event: WheelLike & { readonly cancelable: boolean },
  mode: CameraWheelMode,
  pageHeight: number,
  latch: WheelLatch | null,
  now: number,
): { readonly intent: WheelIntent; readonly latch: WheelLatch | null } {
  if (mode !== 'modifier') return { intent: wheelIntent(event, mode, pageHeight), latch: null };
  const live = latch !== null && now < latch.until ? latch : null;
  if (!event.cancelable) return { intent: { kind: 'page' }, latch: { ...(live ?? { kind: 'page', until: now + WHEEL_LATCH_MS }), passive: true } };
  const held = live?.passive ? null : live;
  const intent = wheelIntent(event, mode, pageHeight);
  if (event.ctrlKey || event.metaKey) return { intent, latch: held };
  const { dx, dy } = wheelTravel(event, pageHeight);
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const still = ax < WHEEL_DEAD_PX && ay < WHEEL_DEAD_PX;
  if (!held) return { intent, latch: still ? null : { kind: intent.kind === 'pan' ? 'pan' : 'page', until: now + WHEEL_LATCH_MS } };
  const as = (kind: WheelLatch['kind']): WheelIntent => (kind === 'page' ? { kind: 'page' } : { kind: 'pan', dx: -dx, dy: 0 });
  if (still) return { intent: as(held.kind), latch: held };
  const agrees = held.kind === 'pan' ? ax > ay : ay >= ax;
  if (agrees) return { intent: as(held.kind), latch: { kind: held.kind, until: now + WHEEL_LATCH_MS } };
  const clearlyAgainst = held.kind === 'pan' ? ay >= ax * WHEEL_CLEAR_RATIO : ax >= ay * WHEEL_CLEAR_RATIO;
  if (!clearlyAgainst) return { intent: as(held.kind), latch: held };
  const run = { count: (held.against?.count ?? 0) + 1, since: held.against?.since ?? now };
  if (run.count >= WHEEL_SWITCH_EVENTS || now - run.since >= WHEEL_SWITCH_MS) {
    const kind = held.kind === 'pan' ? 'page' : 'pan';
    return { intent: as(kind), latch: { kind, until: now + WHEEL_LATCH_MS } };
  }
  return { intent: as(held.kind), latch: { ...held, against: run } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Bounds: the drawing can never be lost.
// ---------------------------------------------------------------------------------------------------------------------

/** A drawing larger than the frame may rest with at most this share of the frame empty past its edge. */
export const EDGE_GAP_SHARE = 0.25;
/** …and always at least this much (the air a Fit leaves around a drawing only a little larger than the frame). */
export const EDGE_AIR_PX = 32;
/** Past a bound the drawing still follows the hand, ever more slowly: however far it is pushed, it goes at most this
 * far past (a rubber band), and springs back on release. */
export const EDGE_STRETCH_PX = 120;

/**
 * Where the drawing's near edge may rest on one axis. A drawing that fits stays whole inside the frame. A larger one
 * may leave empty space past an edge only up to `EDGE_GAP_SHARE` of the frame, growing to that from `EDGE_AIR_PX` as the
 * drawing outgrows the frame (so the rule does not jump as a zoom crosses the frame's size).
 */
export function axisRange(drawn: number, frame: number): readonly [number, number] {
  if (drawn <= frame) return [0, frame - drawn];
  const gap = Math.min(frame * EDGE_GAP_SHARE, Math.max(drawn - frame, EDGE_AIR_PX));
  return [frame - gap - drawn, gap];
}

function stretch(over: number): number {
  return (EDGE_STRETCH_PX * over) / (over + EDGE_STRETCH_PX);
}

function unstretch(shown: number): number {
  // Shown at (or past) the asymptote only through rounding: treat it as far past.
  return shown >= EDGE_STRETCH_PX - 1e-6 ? 1e6 : (EDGE_STRETCH_PX * shown) / (EDGE_STRETCH_PX - shown);
}

/** A raw position (where the hand would put it) to the shown one: inside the range as is, past it stretched. */
export function softAxis(raw: number, [min, max]: readonly [number, number]): number {
  if (raw < min) return min - stretch(min - raw);
  if (raw > max) return max + stretch(raw - max);
  return raw;
}

function rawAxis(shown: number, [min, max]: readonly [number, number]): number {
  if (shown < min) return min - unstretch(min - shown);
  if (shown > max) return max + unstretch(shown - max);
  return shown;
}

function hardAxis(value: number, [min, max]: readonly [number, number]): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Room past a bound that a program-made move gave the view to show a particular thing (a reveal, never more than
 * `inSight` allows; a note making room), per axis: positive past the far bound (the view's x or y above its range),
 * negative past the near one, 0 for none. The view may rest there; a hand that brings it back toward the bounds takes
 * the room away as it goes (`keepSlack`), 1:1, and a stretch past it springs back to it, not to the bound. A gesture's
 * own stretch is never slack, and neither is a resize or a new drawing size (the view comes back inside the bounds).
 */
export interface CameraSlack {
  readonly x: number;
  readonly y: number;
}

export const NO_SLACK: CameraSlack = { x: 0, y: 0 };

function widen([min, max]: readonly [number, number], slack: number): readonly [number, number] {
  return slack > 0 ? [min, max + slack] : slack < 0 ? [min + slack, max] : [min, max];
}

function ranges(view: CameraView, content: CameraSize, frame: CameraSize, slack: CameraSlack = NO_SLACK) {
  return {
    x: widen(axisRange(content.width * view.scale, frame.width), slack.x),
    y: widen(axisRange(content.height * view.scale, frame.height), slack.y),
  };
}

/** How far past its bounds the view stands, per axis (signed as `CameraSlack`): what a program-made move leaves as slack. */
export function overshoot(view: CameraView, content: CameraSize, frame: CameraSize): CameraSlack {
  const r = ranges(view, content, frame);
  const past = (v: number, [min, max]: readonly [number, number]) => (v > max ? v - max : v < min ? v - min : 0);
  return { x: past(view.x, r.x), y: past(view.y, r.y) };
}

/** However far a program moves the drawing past a bound, at least this much of it (or half of it, if that is less, and
 * never more than the frame) stays in the frame on each axis. */
export const SLACK_SHOWN_PX = 120;

/** A program-made move (a reveal) held back where it would leave less than `SLACK_SHOWN_PX` of the drawing in the
 * frame. Inside the bounds it is never held back. A note making room is not held back: it moves only as far as shows
 * its part. */
export function inSight(view: CameraView, content: CameraSize, frame: CameraSize): CameraView {
  const r = ranges(view, content, frame);
  const axis = (v: number, drawn: number, room: number, [min, max]: readonly [number, number]) => {
    const need = Math.min(SLACK_SHOWN_PX, drawn / 2, room);
    return hardAxis(v, [Math.min(min, need - drawn), Math.max(max, room - need)]);
  };
  const x = axis(view.x, content.width * view.scale, frame.width, r.x);
  const y = axis(view.y, content.height * view.scale, frame.height, r.y);
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

/** `slack` once the hand has the view at `view`: it only shrinks, to what is left of it toward the bounds, never grows. */
export function keepSlack(slack: CameraSlack, view: CameraView, content: CameraSize, frame: CameraSize): CameraSlack {
  const o = overshoot(view, content, frame);
  const keep = (s: number, past: number) => (s > 0 && past > 0 ? Math.min(s, past) : s < 0 && past < 0 ? Math.max(s, past) : 0);
  const x = keep(slack.x, o.x);
  const y = keep(slack.y, o.y);
  return x === 0 && y === 0 ? NO_SLACK : { x, y };
}

/** The view moved into bounds (a zoom, a program-made move, the end of a stretch), widened by `slack`. */
export function clampView(view: CameraView, content: CameraSize, frame: CameraSize, slack: CameraSlack = NO_SLACK): CameraView {
  const r = ranges(view, content, frame, slack);
  const x = hardAxis(view.x, r.x);
  const y = hardAxis(view.y, r.y);
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

/** Whether the view stands past a bound (stretched), so it springs back when the hand lets go. */
export function outOfBounds(view: CameraView, content: CameraSize, frame: CameraSize, slack: CameraSlack = NO_SLACK): boolean {
  return clampView(view, content, frame, slack) !== view;
}

function panAxis(shown: number, d: number, range: readonly [number, number]): number {
  const [min, max] = range;
  // Further out than a stretch can reach, with no slack for it (a pinch zoomed it out there): it does not jump to the
  // stretch's edge: it follows the hand 1:1 back toward the bounds, and does not go further out.
  const far = EDGE_STRETCH_PX * 0.95;
  if (shown > max + far) return d < 0 ? shown + d : shown;
  if (shown < min - far) return d > 0 ? shown + d : shown;
  return softAxis(rawAxis(shown, range) + d, range);
}

/**
 * A hand-made pan by `dx`, `dy`: 1:1 inside the bounds, with resistance past them. Inside a program-made `slack` it is
 * 1:1 too, so a view a reveal left past a bound follows the hand back however far out it was.
 */
export function panWithin(view: CameraView, dx: number, dy: number, content: CameraSize, frame: CameraSize, slack: CameraSlack = NO_SLACK): CameraView {
  const r = ranges(view, content, frame, slack);
  return { ...view, x: panAxis(view.x, dx, r.x), y: panAxis(view.y, dy, r.y) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Easing: program-made moves only (Fit, the zoom buttons and keys, zoom to a part, reveal, the spring back).
// ---------------------------------------------------------------------------------------------------------------------

/** Long enough to see where the drawing went, short enough never to wait on it. */
export const CAMERA_EASE_MS = 180;

/** Fast out of the gate, settling into place. */
export function easeOutCubic(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

/**
 * The view a fraction `t` of the way from `a` to `b`. Two views of one drawing differ by a zoom about one fixed screen
 * point (or by a plain pan): the scale goes geometrically and that point stays put, so a zoom step eases about the
 * pointer or the centre it was made about, and Fit glides rather than swinging out and back.
 */
export function interpolateView(a: CameraView, b: CameraView, t: number): CameraView {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const ratio = b.scale / a.scale;
  if (Math.abs(ratio - 1) < 1e-4) return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, scale: a.scale + (b.scale - a.scale) * t };
  const px = (b.x - a.x * ratio) / (1 - ratio);
  const py = (b.y - a.y * ratio) / (1 - ratio);
  const r = ratio ** t;
  return { x: px - (px - a.x) * r, y: py - (py - a.y) * r, scale: a.scale * r };
}

// ---------------------------------------------------------------------------------------------------------------------
// Momentum: a released pan coasts a little (pointer and touch drags; a wheel's own momentum is the system's).
// ---------------------------------------------------------------------------------------------------------------------

/** The coast slows by e every this many ms, so it travels its starting speed × this in all (`MOMENTUM_MAX_TRAVEL_PX`). */
export const MOMENTUM_DECAY_MS = 200;
/** However hard the flick, its coast carries the drawing at most this far, and at most the frame's width (a phone's
 * 390 px): a nudge on from where the hand let go, never a fling. */
export const MOMENTUM_MAX_TRAVEL_PX = 400;
/** A release slower than this (px/ms) is a placement, not a throw: no coast. */
export const MOMENTUM_MIN_SPEED = 0.3;
/** The coast stops below this speed (px/ms). */
export const MOMENTUM_STOP_SPEED = 0.03;
/** A press on a coast faster than this (px/ms) only catches it; at or below it (the slow tail, which looks still) the
 * press stops the coast and is a click as well. */
export const COAST_CATCH_SPEED = 0.15;
/** The release velocity is the hand's over its last this many ms (an older pause is not a throw). */
export const MOMENTUM_WINDOW_MS = 80;

export interface PanSample {
  readonly t: number;
  readonly x: number;
  readonly y: number;
}

/**
 * The hand's velocity at release, px/ms, from its recent samples; zero when it was not moving at the end. With
 * `frameWidth`, capped so the coast travels at most `MOMENTUM_MAX_TRAVEL_PX` and at most that width.
 */
export function releaseVelocity(samples: readonly PanSample[], now: number, frameWidth = Infinity): { readonly vx: number; readonly vy: number } {
  const recent = samples.filter((s) => now - s.t <= MOMENTUM_WINDOW_MS);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (first === undefined || last === undefined || last.t - first.t < 8) return { vx: 0, vy: 0 };
  const dt = last.t - first.t;
  let vx = (last.x - first.x) / dt;
  let vy = (last.y - first.y) / dt;
  const speed = Math.hypot(vx, vy);
  if (speed < MOMENTUM_MIN_SPEED) return { vx: 0, vy: 0 };
  // The coast's whole travel is its starting speed × the decay time.
  const top = Math.min(MOMENTUM_MAX_TRAVEL_PX, frameWidth) / MOMENTUM_DECAY_MS;
  if (speed > top) {
    vx *= top / speed;
    vy *= top / speed;
  }
  return { vx, vy };
}

/** One step of the coast over `dt` ms: how far it moves, and its velocity after (friction, integrated exactly). */
export function momentumStep(vx: number, vy: number, dt: number): { dx: number; dy: number; vx: number; vy: number } {
  const keep = Math.exp(-dt / MOMENTUM_DECAY_MS);
  const travel = MOMENTUM_DECAY_MS * (1 - keep);
  return { dx: vx * travel, dy: vy * travel, vx: vx * keep, vy: vy * keep };
}

/**
 * The coast's next view: it moves by the step and stops at a bound (on that axis, widened by `slack`), never past it.
 * `done` when it has slowed to a stop or has nowhere left to go.
 */
export function coast(
  view: CameraView,
  velocity: { readonly vx: number; readonly vy: number },
  dt: number,
  content: CameraSize,
  frame: CameraSize,
  slack: CameraSlack = NO_SLACK,
): { readonly view: CameraView; readonly vx: number; readonly vy: number; readonly done: boolean } {
  const step = momentumStep(velocity.vx, velocity.vy, dt);
  const r = ranges(view, content, frame, slack);
  const x = hardAxis(view.x + step.dx, r.x);
  const y = hardAxis(view.y + step.dy, r.y);
  const vx = x === view.x + step.dx ? step.vx : 0;
  const vy = y === view.y + step.dy ? step.vy : 0;
  return { view: { ...view, x, y }, vx, vy, done: Math.hypot(vx, vy) < MOMENTUM_STOP_SPEED };
}

// ---------------------------------------------------------------------------------------------------------------------
// Zoom to a part (a double click on it).
// ---------------------------------------------------------------------------------------------------------------------

/** A double-clicked part is shown at least at its drawn size (its words at their own size)… */
export const PART_ZOOM_MIN = 1;
/** …and at most half again as large, however small the part. */
export const PART_ZOOM_MAX = 1.5;
/** Air around the part, px. */
export const PART_ZOOM_PAD_PX = 32;

export interface CameraBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * The view that shows `box` (drawing units) readably: as large as fits in the frame with air around it, between
 * `PART_ZOOM_MIN` and `PART_ZOOM_MAX` (never above the zoom range's top). On an axis where it fits it is centred; where
 * it does not (a big panel at its drawn size) its start (its title) shows, with the rest a pan away.
 */
export function viewForBox(box: CameraBox, frame: CameraSize, zoomMax: number): CameraView {
  const pad = PART_ZOOM_PAD_PX;
  const fits = Math.min((frame.width - pad * 2) / Math.max(1, box.w), (frame.height - pad * 2) / Math.max(1, box.h));
  const scale = Math.min(zoomMax, Math.max(PART_ZOOM_MIN, Math.min(PART_ZOOM_MAX, fits)));
  const along = (start: number, size: number, room: number) => {
    const drawn = size * scale;
    return drawn + pad * 2 <= room ? (room - drawn) / 2 - start * scale : pad - start * scale;
  };
  return { x: along(box.x, box.w, frame.width), y: along(box.y, box.h, frame.height), scale };
}

/** Whether the user asked the system for less motion: then every program-made move is instant and nothing coasts. */
export function prefersReducedMotion(view: { matchMedia?: (query: string) => MediaQueryList } | null | undefined): boolean {
  return typeof view?.matchMedia === 'function' && view.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
