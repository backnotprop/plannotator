/**
 * The diagram camera's rules (diagramCamera.ts), as numbers a person would feel: what a wheel means where, how hard a
 * pinch zooms, that the drawing can never be lost, how a program-made move eases, how a throw coasts and stops, and
 * where a double click lands.
 */
import { describe, expect, test } from 'bun:test';
import {
  axisRange,
  clampView,
  coast,
  easeOutCubic,
  EDGE_AIR_PX,
  EDGE_GAP_SHARE,
  EDGE_STRETCH_PX,
  interpolateView,
  inSight,
  keepSlack,
  latchedWheelIntent,
  NO_SLACK,
  WHEEL_SWITCH_EVENTS,
  overshoot,
  MOMENTUM_DECAY_MS,
  MOMENTUM_MAX_TRAVEL_PX,
  outOfBounds,
  panWithin,
  PART_ZOOM_MAX,
  PART_ZOOM_PAD_PX,
  prefersReducedMotion,
  releaseVelocity,
  viewForBox,
  wheelIntent,
  type CameraView,
  type WheelLatch,
  type WheelLike,
} from './diagramCamera';
import { WHEEL_LATCH_MS } from '../imageZoom';

const wheel = (init: Partial<WheelLike>): WheelLike => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...init });
const content = { width: 2400, height: 1400 };
const frame = { width: 1200, height: 800 };

describe('wheel', () => {
  test('on a canvas that owns the screen, a two-finger scroll pans both ways with the fingers', () => {
    expect(wheelIntent(wheel({ deltaX: 12, deltaY: -30 }), 'always', 800)).toEqual({ kind: 'pan', dx: -12, dy: 30 });
    // Shift turns a mouse wheel sideways, as on a page.
    expect(wheelIntent(wheel({ deltaY: 100, shiftKey: true }), 'always', 800)).toEqual({ kind: 'pan', dx: -100, dy: -0 });
  });

  test('inline in a page, a vertical wheel is the page’s and a sideways swipe pans the drawing', () => {
    expect(wheelIntent(wheel({ deltaY: 100 }), 'modifier', 800)).toEqual({ kind: 'page' });
    // A scroll that drifts a little sideways is still the page's.
    expect(wheelIntent(wheel({ deltaX: 3, deltaY: 40 }), 'modifier', 800)).toEqual({ kind: 'page' });
    expect(wheelIntent(wheel({ deltaX: 40, deltaY: 3 }), 'modifier', 800)).toEqual({ kind: 'pan', dx: -40, dy: 0 });
  });

  test('a pinch and Ctrl/Cmd+wheel zoom everywhere, in about the pointer for an upward wheel', () => {
    for (const mode of ['always', 'modifier'] as const) {
      for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
        const intent = wheelIntent(wheel({ deltaY: -4, ...mod }), mode, 800);
        expect(intent.kind).toBe('zoom');
        expect(intent.kind === 'zoom' && intent.factor).toBeGreaterThan(1);
      }
    }
  });

  test('a normal pinch covers the range: twenty small events at least double the zoom (was x1.17)', () => {
    let scale = 1;
    for (let i = 0; i < 20; i++) {
      const intent = wheelIntent(wheel({ deltaY: -4, ctrlKey: true }), 'always', 800);
      if (intent.kind === 'zoom') scale *= intent.factor;
    }
    expect(scale).toBeGreaterThan(2);
  });

  test('one mouse notch with Ctrl is one step, never a jump', () => {
    const notch = wheelIntent(wheel({ deltaY: -100, ctrlKey: true }), 'always', 800);
    const big = wheelIntent(wheel({ deltaY: -1000, ctrlKey: true }), 'always', 800);
    expect(notch.kind === 'zoom' && notch.factor).toBeLessThan(1.3);
    expect(big.kind === 'zoom' && big.factor).toBe(notch.kind === 'zoom' && notch.factor);
  });

  describe('one wheel gesture keeps the meaning it started with, inline', () => {
    type Step = Partial<WheelLike> & { t: number; cancelable?: boolean };
    /** Runs a gesture's events through the latch; what each one did. */
    const run = (mode: 'always' | 'modifier', steps: Step[]) => {
      let latch: WheelLatch | null = null;
      return steps.map(({ t, cancelable = true, ...init }) => {
        const out = latchedWheelIntent({ ...wheel(init), cancelable }, mode, 800, latch, t);
        latch = out.latch;
        return out.intent;
      });
    };

    test('a page scroll that drifts sideways at its end stays the page’s: the drawing never wobbles', () => {
      // A two-finger scroll down the page, its last events more sideways than down (a trackpad's tail).
      const intents = run('modifier', [
        { t: 0, deltaX: 6, deltaY: 40 }, { t: 16, deltaX: 14, deltaY: 30 }, { t: 32, deltaX: 18, deltaY: 12 }, { t: 48, deltaX: 9, deltaY: 3 },
      ]);
      expect(intents.every(i => i.kind === 'page')).toBe(true);
    });

    test('a sideways pan stays a pan when it drifts down; its drift moves nothing and holds the page', () => {
      const intents = run('modifier', [{ t: 0, deltaX: 40, deltaY: 3 }, { t: 16, deltaX: 10, deltaY: 30 }, { t: 32, deltaX: 0, deltaY: 20 }]);
      expect(intents).toEqual([{ kind: 'pan', dx: -40, dy: 0 }, { kind: 'pan', dx: -10, dy: 0 }, { kind: 'pan', dx: -0, dy: 0 }]);
    });

    test('a new gesture after the wheel rests is judged afresh', () => {
      const intents = run('modifier', [{ t: 0, deltaY: 40 }, { t: 16 + WHEEL_LATCH_MS, deltaX: 40, deltaY: 2 }]);
      expect(intents.map(i => i.kind)).toEqual(['page', 'pan']);
    });

    test('inline, an event the page cannot be stopped from scrolling with is the page’s, and so is the rest of its gesture', () => {
      // The browser sends the rest of such a gesture as it sent its first event: not to be held.
      const intents = run('modifier', [{ t: 0, deltaX: 40, deltaY: 2, cancelable: false }, { t: 16, deltaX: 40, deltaY: 2, cancelable: false }]);
      expect(intents.map(i => i.kind)).toEqual(['page', 'page']);
    });

    test('where the canvas owns the screen, an event that cannot be held still pans (was: the page’s, a dead gesture)', () => {
      expect(run('always', [{ t: 0, deltaX: 40, deltaY: 30, cancelable: false }, { t: 16, deltaX: 0, deltaY: 30, cancelable: false }]))
        .toEqual([{ kind: 'pan', dx: -40, dy: -30 }, { kind: 'pan', dx: -0, dy: -30 }]);
    });

    /** `count` events `every` ms apart from `t0`, each `dx` × `dy`. */
    const events = (t0: number, count: number, every: number, deltaX: number, deltaY: number): Step[] =>
      Array.from({ length: count }, (_, i) => ({ t: t0 + i * every, deltaX, deltaY }));

    test('after a sideways pan and its momentum, a vertical scroll is the page’s within 250 ms, never for the gesture’s length', () => {
      // A pan, its momentum tail of small sideways events, then the fingers scroll down at once.
      const pan = [...events(0, 10, 16, 30, 1), ...events(160, 40, 16, 1, 0.2)];
      const lastSideways = pan[pan.length - 1]!.t;
      const down = events(lastSideways + 16, 40, 16, 0, 30);
      const intents = run('modifier', [...pan, ...down]).slice(pan.length);
      const firstPage = intents.findIndex(i => i.kind === 'page');
      expect(firstPage).toBeGreaterThanOrEqual(0);
      expect(down[firstPage]!.t - lastSideways).toBeLessThanOrEqual(250);
      expect(intents.slice(firstPage).every(i => i.kind === 'page')).toBe(true);
      // A slow wheel (a notch every 100 ms) after a pan: its second notch is the page's.
      const slow = run('modifier', [...events(0, 5, 16, 30, 1), ...events(180, 3, 100, 0, 100)]).slice(5);
      expect(slow.map(i => i.kind)).toEqual(['pan', 'page', 'page']);
    });

    test('a vertical scroll that drifts after a pan is never held longer than 250 ms after the sideways events stop leading', () => {
      // Down and a little sideways (not clearly either way): no switch, but nothing renews the pan either.
      const intents = run('modifier', [...events(0, 5, 16, 30, 1), ...events(80, 30, 16, 10, 15)]).slice(5);
      const firstPage = intents.findIndex(i => i.kind === 'page');
      expect(firstPage).toBeGreaterThanOrEqual(0);
      // Measured from its first event, the first that the sideways events no longer led.
      expect(firstPage * 16).toBeLessThanOrEqual(WHEEL_LATCH_MS);
    });

    test('after a page scroll and its long momentum tail, a deliberate sideways swipe pans within 250 ms of its start', () => {
      // A scroll down, then macOS momentum events up to the moment the fingers land and swipe sideways.
      const scroll = [...events(0, 10, 16, 0, 30), ...events(160, 30, 16, 0, 1)];
      const start = 160 + 30 * 16;
      const swipe = events(start, 40, 16, 30, 1);
      const intents = run('modifier', [...scroll, ...swipe]).slice(scroll.length);
      const firstPan = intents.findIndex(i => i.kind === 'pan');
      expect(firstPan).toBeGreaterThanOrEqual(0);
      expect(swipe[firstPan]!.t - start).toBeLessThanOrEqual(250);
      // From there on the whole swipe pans (its own events never renewed the page's latch: was page for all 40).
      expect(intents.slice(firstPan).every(i => i.kind === 'pan')).toBe(true);
      // It switches on its third event; a slow one (an event every 90 ms) once its run is 80 ms old.
      expect(intents.slice(0, 3).map(i => i.kind)).toEqual(['page', 'page', 'pan']);
      const slow = run('modifier', [...events(0, 10, 16, 0, 30), ...events(176, 2, 90, 30, 1)]).slice(10);
      expect(slow.map(i => i.kind)).toEqual(['page', 'pan']);
    });

    /**
     * Gestures as Chrome sends them: each one's first event can be held; if the page was left to scroll with it (not
     * held), every later event of that gesture cannot be. What each event did, per gesture.
     */
    const chrome = (gestures: { t0: number; count: number; every: number; deltaX: number; deltaY: number }[]) => {
      let latch: WheelLatch | null = null;
      return gestures.map(({ t0, count, every, deltaX, deltaY }) => {
        let held = true;
        return Array.from({ length: count }, (_, i) => {
          const out = latchedWheelIntent({ ...wheel({ deltaX, deltaY }), cancelable: i === 0 || held }, 'modifier', 800, latch, t0 + i * every);
          latch = out.latch;
          if (i === 0) held = out.intent.kind !== 'page';
          return out.intent.kind;
        });
      });
    };

    test('in Chrome, a sideways swipe just after a page scroll and its momentum pans from its first event (was: a dead swipe)', () => {
      // A scroll down and its momentum tail, then the fingers land and swipe sideways 150 ms after its last event.
      const [scroll, swipe] = chrome([
        { t0: 0, count: 50, every: 16, deltaX: 0, deltaY: 20 },
        { t0: 49 * 16 + 150, count: 20, every: 16, deltaX: 30, deltaY: 1 },
      ]);
      expect(scroll!.every(kind => kind === 'page')).toBe(true);
      expect(swipe!.every(kind => kind === 'pan')).toBe(true);
    });

    test('in Chrome, a vertical scroll just after a pan still reaches the page', () => {
      const [pan, down] = chrome([
        { t0: 0, count: 20, every: 16, deltaX: 30, deltaY: 1 },
        { t0: 19 * 16 + 150, count: 20, every: 16, deltaX: 0, deltaY: 30 },
      ]);
      expect(pan!.every(kind => kind === 'pan')).toBe(true);
      const firstPage = down!.indexOf('page');
      expect(firstPage).toBeGreaterThanOrEqual(0);
      expect(firstPage).toBeLessThan(WHEEL_SWITCH_EVENTS);
      expect(down!.slice(firstPage).every(kind => kind === 'page')).toBe(true);
    });

    test('a pinch zooms whatever the gesture was; the screen-owning canvas keeps the per-event rule', () => {
      expect(run('modifier', [{ t: 0, deltaY: 40 }, { t: 16, deltaY: -4, ctrlKey: true }])[1]!.kind).toBe('zoom');
      expect(run('always', [{ t: 0, deltaY: 40 }, { t: 16, deltaX: 30, deltaY: 0 }])).toEqual([{ kind: 'pan', dx: -0, dy: -40 }, { kind: 'pan', dx: -30, dy: -0 }]);
    });
  });

  test('a trackpad coming to rest is no move and does not hold the page', () => {
    expect(wheelIntent(wheel({ deltaY: 0.05 }), 'always', 800)).toEqual({ kind: 'page' });
    expect(wheelIntent(wheel({ deltaY: 0.05, ctrlKey: true }), 'always', 800)).toEqual({ kind: 'page' });
  });
});

describe('bounds', () => {
  test('a drawing smaller than the frame rests whole inside it', () => {
    expect(axisRange(50, 1200)).toEqual([0, 1150]);
    expect(axisRange(1200, 1200)).toEqual([0, 0]);
    // The whole drawing at a third of its size, thrown far right and far up: it rests against those edges, all in view.
    const small = clampView({ x: 3012, y: -5000, scale: 1 / 3 }, content, frame);
    expect(small.x + content.width / 3).toBeCloseTo(frame.width, 6);
    expect(small.y).toBe(0);
  });

  test('a drawing larger than the frame leaves at most a quarter of the frame empty past its edge', () => {
    expect(axisRange(2400, 1200)).toEqual([1200 * (1 - EDGE_GAP_SHARE) - 2400, 1200 * EDGE_GAP_SHARE]);
    // Thrown right and up: the left edge rests a quarter in, the bottom edge a quarter up from the frame's bottom.
    const thrown = clampView({ x: 3012, y: -5000, scale: 1 }, content, frame);
    expect(thrown.x).toBe(frame.width * EDGE_GAP_SHARE);
    expect(thrown.y + content.height).toBe(frame.height * (1 - EDGE_GAP_SHARE));
    // The frame is never more than a quarter empty, however hard it was thrown, on either side.
    for (const x of [-1e5, -3000, 0, 1e5]) {
      const v = clampView({ x, y: 0, scale: 1 }, content, frame);
      const empty = Math.max(0, v.x) + Math.max(0, frame.width - (v.x + content.width));
      expect(empty).toBeLessThanOrEqual(frame.width * EDGE_GAP_SHARE);
    }
  });

  test('just larger than the frame, it may move only a little (the air a Fit leaves), not a quarter at once', () => {
    expect(axisRange(1210, 1200)).toEqual([1200 - EDGE_AIR_PX - 1210, EDGE_AIR_PX]);
    expect(axisRange(1300, 1200)).toEqual([1200 - 100 - 1300, 100]);
  });

  test('inside the bounds a pan is 1:1', () => {
    const view = { x: -100, y: -50, scale: 1 };
    expect(panWithin(view, 37, -21, content, frame)).toEqual({ x: -63, y: -71, scale: 1 });
  });

  test('past a bound the drawing resists more the further it goes, and never goes more than the stretch past', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    let view: CameraView = { x: edge, y: 0, scale: 1 };
    const overs: number[] = [];
    for (let i = 0; i < 50; i++) {
      view = panWithin(view, 40, 0, content, frame);
      overs.push(view.x - edge);
    }
    expect(overs[0]).toBeGreaterThan(0);
    expect(overs[0]).toBeLessThan(40);
    for (let i = 1; i < overs.length; i++) {
      expect(overs[i]).toBeGreaterThan(overs[i - 1]);
      expect(overs[i] - overs[i - 1]).toBeLessThan(overs[i - 1] - (overs[i - 2] ?? 0) + 1e-9);
    }
    expect(overs.at(-1)!).toBeLessThan(EDGE_STRETCH_PX);
    expect(outOfBounds(view, content, frame)).toBe(true);
    // Bringing the hand back retraces the same path: the stretch is a function of how far the hand went.
    for (let i = 0; i < 50; i++) view = panWithin(view, -40, 0, content, frame);
    expect(view.x).toBeCloseTo(edge, 6);
  });

  test('a view a program put far past a bound (a reveal) does not jump on the next drag: back toward the bounds is 1:1', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    const revealed: CameraView = { x: edge + 400, y: 0, scale: 1 };
    expect(panWithin(revealed, 10, 0, content, frame).x).toBe(edge + 400);
    expect(panWithin(revealed, -30, 0, content, frame).x).toBe(edge + 370);
    expect(outOfBounds(revealed, content, frame)).toBe(true);
  });

  test('a view a program left a little past a bound follows the hand back 1:1, at any overshoot (was 600 px of hand for 100)', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    for (const over of [20, 60, 100, 110, 300]) {
      let view: CameraView = { x: edge + over, y: 0, scale: 1 };
      let slack = overshoot(view, content, frame);
      expect(slack).toEqual({ x: over, y: 0 });
      let hand = 0;
      while (view.x > edge + 1e-9 && hand < 2000) {
        const next = panWithin(view, -10, 0, content, frame, slack);
        expect(next.x).toBeCloseTo(view.x - 10, 9);
        view = next;
        slack = keepSlack(slack, view, content, frame);
        hand += 10;
      }
      expect(hand).toBe(Math.ceil(over / 10) * 10);
      // Back inside, the room is gone: a push out again is a stretch from the bound, and lets go back to it.
      expect(slack).toEqual(NO_SLACK);
    }
  });

  test('the hand only uses up a program’s room: a push further out stretches from where it rests, and lets go back there', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    const rest: CameraView = { x: edge + 100, y: 0, scale: 1 };
    const slack = overshoot(rest, content, frame);
    const pushed = panWithin(rest, 40, 0, content, frame, slack);
    expect(pushed.x).toBeGreaterThan(rest.x);
    expect(pushed.x).toBeLessThan(rest.x + 40);
    expect(keepSlack(slack, pushed, content, frame)).toEqual(slack);
    expect(clampView(pushed, content, frame, slack)).toEqual(rest);
    // Brought half way back and let go: it rests there, where the hand left it.
    const half = panWithin(rest, -50, 0, content, frame, slack);
    const left = keepSlack(slack, half, content, frame);
    expect(left).toEqual({ x: 50, y: 0 });
    expect(clampView(half, content, frame, left)).toBe(half);
  });

  test('a program’s move past a bound keeps 120 px of the drawing in the frame (half of a small one); inside the bounds it is untouched', () => {
    const shown = (v: CameraView, drawn: number, room: number) => Math.min(room, v.x + drawn * v.scale) - Math.max(0, v.x);
    // Far right and far left of the frame.
    for (const x of [5000, -9000]) {
      const held = inSight({ x, y: 0, scale: 1 }, content, frame);
      expect(shown(held, content.width, frame.width)).toBeCloseTo(120, 9);
    }
    const small = { width: 100, height: 100 };
    expect(shown(inSight({ x: 5000, y: 0, scale: 1 }, small, frame), small.width, frame.width)).toBeCloseTo(50, 9);
    // A little past a bound (less than that would hide) and inside the bounds: as asked.
    const near = { x: 600, y: 0, scale: 1 };
    expect(inSight(near, content, frame)).toBe(near);
    const inside = { x: -100, y: -100, scale: 1 };
    expect(inSight(inside, content, frame)).toBe(inside);
  });

  test('a coast from a program’s room does not jump into the bounds on its first frame', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    const rest: CameraView = { x: edge + 100, y: 0, scale: 1 };
    const next = coast(rest, { vx: -1, vy: 0 }, 16, content, frame, overshoot(rest, content, frame));
    expect(next.view.x).toBeGreaterThan(edge + 80);
    expect(next.view.x).toBeLessThan(rest.x);
  });
});

describe('easing', () => {
  test('ease-out: from 0 to 1, fast first, never overshooting', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.25)).toBeGreaterThan(0.5);
    let last = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const v = easeOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(last);
      expect(v).toBeLessThanOrEqual(1);
      last = v;
    }
  });

  test('a zoom step eases about the point it was made about: that point stays put the whole way', () => {
    const a = { x: 100, y: 40, scale: 0.5 };
    const p = { x: 600, y: 400 };
    const ratio = 1.25;
    const b = { x: p.x - (p.x - a.x) * ratio, y: p.y - (p.y - a.y) * ratio, scale: a.scale * ratio };
    for (const t of [0, 0.2, 0.5, 0.8, 1]) {
      const v = interpolateView(a, b, t);
      // The drawing point under p at the start is under p at every frame.
      const drawingX = (p.x - a.x) / a.scale;
      expect(v.x + drawingX * v.scale).toBeCloseTo(p.x, 6);
    }
    expect(interpolateView(a, b, 1)).toEqual(b);
  });

  test('a plain pan eases in a straight line', () => {
    const v = interpolateView({ x: 0, y: 0, scale: 1 }, { x: 100, y: -40, scale: 1 }, 0.5);
    expect(v).toEqual({ x: 50, y: -20, scale: 1 });
  });
});

describe('momentum', () => {
  const samples = (vx: number, n = 6, step = 16, t0 = 1000) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * step, x: i * step * vx, y: 0 }));

  test('a slow release or a pause before letting go is a placement: no coast', () => {
    expect(releaseVelocity(samples(0.1), 1080)).toEqual({ vx: 0, vy: 0 });
    // A quick move, then held still for 200 ms before release.
    expect(releaseVelocity(samples(2), 1080 + 200)).toEqual({ vx: 0, vy: 0 });
  });

  test('a throw is measured, and capped so one flick cannot fling it away', () => {
    expect(releaseVelocity(samples(1.5), 1080).vx).toBeCloseTo(1.5, 6);
    expect(releaseVelocity(samples(40), 1080).vx).toBeCloseTo(MOMENTUM_MAX_TRAVEL_PX / MOMENTUM_DECAY_MS, 6);
  });

  test('the hardest flick coasts at most 400 px, and at most the frame’s width on a phone', () => {
    const travel = (frameWidth: number) => {
      let view: CameraView = { x: -1000, y: -300, scale: 1 };
      let v = releaseVelocity(samples(40), 1080, frameWidth);
      for (let i = 0; i < 400; i++) {
        const next = coast(view, v, 16, { width: 1e5, height: 1e5 }, { width: frameWidth, height: 800 });
        view = next.view;
        v = next;
        if (next.done) break;
      }
      return view.x + 1000;
    };
    expect(travel(1200)).toBeLessThanOrEqual(MOMENTUM_MAX_TRAVEL_PX);
    expect(travel(1200)).toBeGreaterThan(MOMENTUM_MAX_TRAVEL_PX * 0.95);
    expect(travel(390)).toBeLessThanOrEqual(390);
  });

  test('the coast slows by friction and stops, about a decay length from the release', () => {
    let view: CameraView = { x: -1000, y: -300, scale: 1 };
    let v = { vx: 1.5, vy: 0 };
    let frames = 0;
    for (; frames < 400; frames++) {
      const next = coast(view, v, 16, content, frame);
      expect(Math.abs(next.vx)).toBeLessThan(Math.abs(v.vx));
      view = next.view;
      v = next;
      if (next.done) break;
    }
    expect(frames).toBeLessThan(120);
    // Distance ≈ v × decay time.
    expect(view.x + 1000).toBeGreaterThan(1.5 * MOMENTUM_DECAY_MS * 0.9);
    expect(view.x + 1000).toBeLessThan(1.5 * MOMENTUM_DECAY_MS * 1.01);
  });

  test('a coast stops at a bound, never past it', () => {
    const edge = frame.width * EDGE_GAP_SHARE;
    let view: CameraView = { x: edge - 50, y: 0, scale: 1 };
    let v = { vx: 4, vy: 0 };
    for (let i = 0; i < 100; i++) {
      const next = coast(view, v, 16, content, frame);
      view = next.view;
      v = next;
      expect(view.x).toBeLessThanOrEqual(edge);
      if (next.done) break;
    }
    expect(view.x).toBe(edge);
    expect(v.vx).toBe(0);
  });
});

describe('zoom to a part', () => {
  test('a small part comes up half again its size, centred', () => {
    const tile = { x: 400, y: 300, w: 200, h: 30 };
    const view = viewForBox(tile, frame, 8);
    expect(view.scale).toBe(PART_ZOOM_MAX);
    expect(view.x + (tile.x + tile.w / 2) * view.scale).toBeCloseTo(frame.width / 2, 6);
    expect(view.y + (tile.y + tile.h / 2) * view.scale).toBeCloseTo(frame.height / 2, 6);
  });

  test('a panel that fits is shown whole', () => {
    const panel = { x: 100, y: 100, w: 900, h: 500 };
    const view = viewForBox(panel, frame, 8);
    expect(view.scale).toBeCloseTo((frame.width - PART_ZOOM_PAD_PX * 2) / 900, 6);
  });

  test('a panel too big to read whole is shown at its drawn size from its title, the rest a pan away', () => {
    const panel = { x: 100, y: 200, w: 2000, h: 1200 };
    const view = viewForBox(panel, frame, 8);
    expect(view.scale).toBe(1);
    expect(view.x + panel.x).toBe(PART_ZOOM_PAD_PX);
    expect(view.y + panel.y).toBe(PART_ZOOM_PAD_PX);
  });

  test('a part in the drawing\'s corner comes as near the centre as the bounds allow, and stays in view', () => {
    const corner = { x: 0, y: 0, w: 200, h: 100 };
    const view = clampView(viewForBox(corner, frame, 8), content, frame);
    expect(view.scale).toBe(PART_ZOOM_MAX);
    // Moved toward the centre by a quarter of the frame on each axis (the most empty space allowed)…
    expect(view.x).toBe(frame.width * EDGE_GAP_SHARE);
    expect(view.y).toBe(frame.height * EDGE_GAP_SHARE);
    // …and whole in the frame.
    expect(view.x + corner.w * view.scale).toBeLessThanOrEqual(frame.width);
    expect(view.y + corner.h * view.scale).toBeLessThanOrEqual(frame.height);
  });
});

test('reduced motion is read from the window, and absent media queries mean motion', () => {
  const query = (matches: boolean) => ({ matchMedia: (q: string) => ({ matches: matches && q.includes('reduce') }) as MediaQueryList });
  expect(prefersReducedMotion(query(true))).toBe(true);
  expect(prefersReducedMotion(query(false))).toBe(false);
  expect(prefersReducedMotion({})).toBe(false);
  expect(prefersReducedMotion(null)).toBe(false);
});
