/**
 * Comment pins on a drawing in a frame. While the person pans, each pin goes with its part or stands at the frame's
 * edge: it never hops along a row or swaps sides. Several comments on one part stack together beside it.
 */
import { expect, test } from 'bun:test';
import { renderDiagram, type DiagramPart } from '@plannotator/diagrams';
import { PIN_SIZE, partFace, partKey, placeCommentPins } from './nativeDiagramDrawing';
import { FRAME_FIT, frameHeight } from './nativeDiagramFrame';
import { fitWidthInHost } from './useDiagramViewport';
import { harbor } from '../../test-setup/harborDiagram';

type Box = { left: number; top: number; width: number; height: number };
const pinBox = (p: { x: number; y: number }): Box => ({ left: p.x - PIN_SIZE / 2, top: p.y - PIN_SIZE / 2, width: PIN_SIZE, height: PIN_SIZE });
function overlapArea(a: Box, b: Box) {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}
const wordsOf = (part: DiagramPart, view: { x: number; y: number; scale: number }): Box => {
  const face = partFace(part, view);
  return { left: face.left + 3, top: face.top + 3, width: face.width - 6, height: face.height - 6 };
};
/** How far a pin box is from the part: 0 when it touches it. */
function gapTo(pin: Box, face: Box) {
  const dx = Math.max(0, face.left - (pin.left + pin.width), pin.left - (face.left + face.width));
  const dy = Math.max(0, face.top - (pin.top + pin.height), pin.top - (face.top + face.height));
  return Math.hypot(dx, dy);
}

async function setup() {
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  const part = (id: string) => drawing.parts.find(p => p.id === id)!;
  const on = (id: string, n: number) => Array.from({ length: n }, (_, i) => ({
    id: `${id}${i}`, text: 'Note', anchor: { kind: part(id).kind, id, title: part(id).title, x: .5, y: .5 },
  }));
  return { drawing, parts, part, on };
}

// A message (686 px), beside an open file (372 px), a phone (358 px): each frame at its height for the drawing.
const WIDTHS = [686, 372, 358] as const;

test('panning 1 px at a time past the frame’s right, left and bottom edges, every pin moves at most the pan step', async () => {
  const { drawing, parts, part, on } = await setup();
  let sweeps = 0;
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const fit = fitWidthInHost(frame, drawing, FRAME_FIT).scale;
    for (const scale of [fit, 1, 2]) {
      // Right edge: the rightmost part moves right until only 4 px of it show. Left edge: the leftmost part moves left.
      for (const [id, dir] of [['fleet', 1], ['build', -1]] as const) {
        const p = part(id);
        for (const n of [1, 2, 3]) {
          // The part's top sits 60 px into the frame, so the row above it is in the frame throughout.
          const y = 60 - p.y * scale;
          const startLeft = dir > 0 ? width - p.w * scale - 160 : 160;
          const endLeft = dir > 0 ? width - 4 : 4 - p.w * scale;
          let last: { x: number; y: number }[] | undefined;
          for (let left = startLeft; dir > 0 ? left <= endLeft : left >= endLeft; left += dir) {
            const pins = placeCommentPins(on(id, n), parts, { x: left - p.x * scale, y, scale }, frame);
            expect(pins).toHaveLength(n);
            if (last) {
              for (const [i, pin] of pins.entries()) {
                expect(Math.abs(pin.x - last[i].x)).toBeLessThanOrEqual(1.001);
                expect(Math.abs(pin.y - last[i].y)).toBeLessThanOrEqual(0.001);
              }
            }
            last = pins;
          }
          sweeps++;
        }
      }
      // Bottom edge: a part moves down until only its top pixel shows; its pins stop at the frame's foot.
      const p = part('fleet');
      for (const n of [1, 3]) {
        const x = width / 2 - (p.x + p.w / 2) * scale;
        let last: { x: number; y: number }[] | undefined;
        for (let top = Math.max(40, frame.height - p.h * scale - 120); top <= frame.height - 1; top++) {
          const pins = placeCommentPins(on('fleet', n), parts, { x, y: top - p.y * scale, scale }, frame);
          if (last) {
            for (const [i, pin] of pins.entries()) {
              expect(Math.abs(pin.y - last[i].y)).toBeLessThanOrEqual(1.001);
              expect(Math.abs(pin.x - last[i].x)).toBeLessThanOrEqual(0.001);
            }
          }
          last = pins;
        }
        sweeps++;
      }
    }
  }
  expect(sweeps).toBe(WIDTHS.length * 3 * (2 * 3 + 2));
});

const shows = (part: DiagramPart, view: { x: number; y: number; scale: number }, frame: { width: number; height: number }) => {
  const f = partFace(part, view);
  return f.left < frame.width && f.left + f.width > 0 && f.top < frame.height && f.top + f.height > 0;
};

test('scrolling a part up past the frame’s top, one pixel at a time, no pin moves more than the step', async () => {
  // Before, once a part's top came within about 23 px of the frame's top, its row of pins switched to its right side.
  const { drawing, parts, part, on } = await setup();
  let worst = 0;
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const fit = fitWidthInHost(frame, drawing, FRAME_FIT).scale;
    for (const scale of [fit, 1, 2]) for (const id of ['build', 'canary', 'schedule', 'gate', 'fleet']) for (const n of [1, 3, 6]) {
      const p = part(id);
      const x = width / 2 - (p.x + p.w / 2) * scale;
      let last: { x: number; y: number }[] | undefined;
      for (let top = 120; top >= 1 - p.h * scale; top--) {
        const view = { x, y: top - p.y * scale, scale };
        const pins = placeCommentPins(on(id, n), parts, view, frame);
        if (last && shows(p, view, frame)) for (const [i, pin] of pins.entries()) worst = Math.max(worst, Math.hypot(pin.x - last[i].x, pin.y - last[i].y));
        last = pins;
      }
    }
  }
  expect(worst).toBeLessThanOrEqual(1.001);
});

test('with pins on every panel, panning sideways or up and down one pixel at a time, no pin moves more than the step', async () => {
  // Before, at Fit, two parts' stacks held at the same edge met and one jumped to another side (23 to 119 px).
  const { drawing, parts, on } = await setup();
  let worst = 0, frames = 0;
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const fit = fitWidthInHost(frame, drawing, FRAME_FIT);
    for (const scale of [fit.scale, 0.5, 1]) for (const n of [1, 2, 3]) for (const across of [true, false]) {
      const comments = ['build', 'canary', 'schedule', 'gate', 'fleet'].flatMap(id => on(id, n));
      const span = across ? drawing.width * scale + width : drawing.height * scale + frame.height;
      let last: { x: number; y: number; part: DiagramPart }[] | undefined, lastView = fit;
      for (let k = 0; k <= span; k++) {
        const view = across ? { x: width - k, y: fit.y, scale } : { x: (width - drawing.width * scale) / 2, y: frame.height - k, scale };
        const pins = placeCommentPins(comments, parts, view, frame);
        if (last) for (const [i, pin] of pins.entries()) {
          if (!shows(pin.part, view, frame) || !shows(pin.part, lastView, frame)) continue;
          worst = Math.max(worst, Math.hypot(pin.x - last[i].x, pin.y - last[i].y));
          frames++;
        }
        last = pins; lastView = view;
      }
    }
  }
  expect(frames).toBeGreaterThan(10_000);
  expect(worst).toBeLessThanOrEqual(1.001);
});

test('in the first Fit view, with pins on every panel, no two pins overlap', async () => {
  // Stacks held at a frame edge may overlap once the drawing is panned; the view a person first sees must not.
  const { drawing, parts, on } = await setup();
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const view = fitWidthInHost(frame, drawing, FRAME_FIT);
    for (const n of [1, 3]) {
      const pins = placeCommentPins(['build', 'canary', 'schedule', 'gate', 'fleet'].flatMap(id => on(id, n)), parts, view, frame);
      expect(pins).toHaveLength(5 * n);
      const overlaps: string[] = [];
      for (let i = 0; i < pins.length; i++) for (let j = i + 1; j < pins.length; j++) {
        if (overlapArea(pinBox(pins[i]), pinBox(pins[j])) > 0) overlaps.push(`${width}px, ${n} per panel: ${pins[i].comment.id} and ${pins[j].comment.id}`);
      }
      expect(overlaps).toEqual([]);
    }
  }
});

test('a part’s pins stack by comment number, and a new comment adds a pin without moving the others', async () => {
  const { drawing, parts, part, on } = await setup();
  const frame = { width: 686, height: frameHeight(686, drawing) };
  const view = fitWidthInHost(frame, drawing, FRAME_FIT);
  for (const id of ['canary', 'gate', 'fleet']) {
    const numbered = on(id, 3).map((c, i) => ({ ...c, number: i + 1 }));
    const inOrder = placeCommentPins(numbered, parts, view, frame);
    // A host that lists them out of number order gets the same pins for the same numbers.
    const shuffled = placeCommentPins([numbered[2], numbered[0], numbered[1]], parts, view, frame);
    for (const pin of shuffled) {
      const same = inOrder.find(p => p.comment.id === pin.comment.id)!;
      expect([pin.x, pin.y]).toEqual([same.x, same.y]);
    }
    // Pin 1 stands at the part's corner whatever the count, and a fourth comment leaves pins 1 to 3 where they were.
    const four = placeCommentPins([...numbered, { ...on(id, 4)[3], number: 4 }], parts, view, frame);
    for (const pin of inOrder) {
      const same = four.find(p => p.comment.id === pin.comment.id)!;
      expect([same.x, same.y]).toEqual([pin.x, pin.y]);
    }
    expect(part(id)).toBeDefined();
  }
});

test('pins keep off a group’s title, and in a crowded view every pin is drawn inside the frame', async () => {
  const { drawing, parts, part, on } = await setup();
  const group = drawing.parts.find(p => p.kind === 'group')!;
  const firstMember = Math.min(...drawing.parts.filter(p => p !== group && p.kind !== 'link' && p.x >= group.x && p.y >= group.y &&
    p.x + p.w <= group.x + group.w && p.y + p.h <= group.y + group.h).map(p => p.y));
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const view = fitWidthInHost(frame, drawing, FRAME_FIT);
    const band = partFace({ ...group, h: firstMember - group.y }, view);
    // The group's title band, less its rim, is where "Independent checks" is written. In a message there is room
    // beside the canary berth for its pins; on a phone at Fit every stack covers something.
    const title = { left: band.left + 3, top: band.top + 3, width: band.width - 6, height: band.height - 6 };
    if (width === 686) for (const n of [1, 3, 6]) for (const pin of placeCommentPins(on('canary', n), parts, view, frame)) expect(overlapArea(pinBox(pin), title)).toBe(0);
    // Eight comments on each of the five panels: more pins than fit beside them.
    const crowd = ['build', 'canary', 'schedule', 'gate', 'fleet'].flatMap(id => on(id, 8));
    for (const pin of placeCommentPins(crowd, parts, view, frame)) {
      const box = pinBox(pin);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.left + box.width).toBeLessThanOrEqual(width);
      expect(box.top + box.height).toBeLessThanOrEqual(frame.height);
    }
    expect(part('canary')).toBeDefined();
  }
});

test('six comments on one part stack beside it: apart, off its words, inside the frame, none far from it', async () => {
  const { drawing, parts, part, on } = await setup();
  for (const width of WIDTHS) {
    const frame = { width, height: frameHeight(width, drawing) };
    const view = fitWidthInHost(frame, drawing, FRAME_FIT);
    for (const scale of [view.scale, view.scale * 2]) {
      const at = { ...view, scale };
      for (const id of ['build', 'canary', 'schedule', 'gate', 'fleet']) {
        const p = part(id);
        const face = partFace(p, at);
        if (face.left + face.width < 0 || face.left > width || face.top + face.height < 0 || face.top > frame.height) continue;
        const pins = placeCommentPins(on(id, 6), parts, at, frame);
        expect(pins).toHaveLength(6);
        for (const pin of pins) {
          const box = pinBox(pin);
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.top).toBeGreaterThanOrEqual(0);
          expect(box.left + box.width).toBeLessThanOrEqual(width);
          expect(box.top + box.height).toBeLessThanOrEqual(frame.height);
          // Off its words, unless the part comes within a pin of the frame's edge: a stack held there can lie on it.
          const room = face.left >= PIN_SIZE && face.top >= PIN_SIZE && face.left + face.width <= width - PIN_SIZE && face.top + face.height <= frame.height - PIN_SIZE;
          if (room) expect(overlapArea(box, wordsOf(p, at))).toBe(0);
          // Before, the third to sixth pins walked a whole row away (up to about 130 px); now each is at most a pin away.
          expect(gapTo(box, face)).toBeLessThanOrEqual(PIN_SIZE + 2);
        }
        for (const [i, a] of pins.entries()) for (const b of pins.slice(i + 1)) expect(overlapArea(pinBox(a), pinBox(b))).toBe(0);
      }
    }
  }
});

test('where room allows, a part’s pins are not drawn over the words of the part next to it', async () => {
  const { drawing, parts, part, on } = await setup();
  // Beside an open file: the schedule check sits right under the canary berth, so a row above it would cover the canary's footer.
  const frame = { width: 372, height: frameHeight(372, drawing) };
  const view = fitWidthInHost(frame, drawing, FRAME_FIT);
  for (const n of [1, 3]) {
    const pins = placeCommentPins(on('schedule', n), parts, view, frame);
    for (const pin of pins) expect(overlapArea(pinBox(pin), wordsOf(part('canary'), view))).toBe(0);
  }
});
