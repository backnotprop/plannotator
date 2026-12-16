/**
 * Where a comment's note opens on a drawing in the Inbox: beside its part, off the neighbouring parts' words where
 * there is room, and on a phone never over the zoom strip or Ask AI.
 */
import { expect, test } from 'bun:test';
import { renderDiagram } from '@plannotator/diagrams';
import { PIN_SIZE, othersWords, partFace, partKey, placeCommentPins } from './nativeDiagramDrawing';
import { FRAME_FIT, frameHeight } from './nativeDiagramFrame';
import { placeNativeNote } from './nativeNotePlacement';
import { fitWidthInHost } from './useDiagramViewport';
import { harbor } from '../../test-setup/harborDiagram';

type Box = { left: number; top: number; width: number; height: number };
const pinBox = (p: { x: number; y: number }): Box => ({ left: p.x - PIN_SIZE / 2, top: p.y - PIN_SIZE / 2, width: PIN_SIZE, height: PIN_SIZE });
function overlapArea(a: Box, b: Box) {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

async function firstView(width: number) {
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  const frame = { width, height: frameHeight(width, drawing) };
  const view = fitWidthInHost(frame, drawing, FRAME_FIT);
  const part = (id: string) => drawing.parts.find(p => p.id === id)!;
  const on = (id: string, n: number) => Array.from({ length: n }, (_, i) => ({
    id: `${id}${i}`, text: 'Note', anchor: { kind: part(id).kind, id, title: part(id).title, x: .5, y: .5 },
  }));
  return { drawing, parts, frame, view, part, on };
}

test('in a message, a note opens clear of the neighbouring panels’ words (before, the canary’s covered the release gate’s title)', async () => {
  // A message at 1440 px: the frame is 686 px wide; the zoom strip and Ask AI stand in the bottom band.
  const { drawing, parts, frame, view, part, on } = await firstView(686);
  const controls = [{ left: 16, top: frame.height - 56, width: 132, height: 40 }, { left: frame.width - 106, top: frame.height - 56, width: 90, height: 40 }];
  for (const id of ['canary', 'schedule', 'gate']) {
    const [pin] = placeCommentPins(on(id, 1), parts, view, frame);
    const face = partFace(part(id), view);
    const others = othersWords(part(id), parts, view);
    const note = placeNativeNote(pinBox(pin), face, 316, 88, frame.width, frame.height, [pinBox(pin)], controls, others);
    const card = { left: note.left, top: note.top, width: 316, height: 88 };
    expect(overlapArea(card, face)).toBe(0);
    for (const panel of drawing.parts.filter(p => p.kind === 'panel' && p.id !== id)) {
      const f = partFace(panel, view);
      expect(overlapArea(card, { left: f.left + 3, top: f.top + 3, width: f.width - 6, height: f.height - 6 })).toBe(0);
    }
  }
});

test('on a phone, a note with no clear place sits above the zoom strip and Ask AI, and the drawing moves up to show its part', async () => {
  // A phone: the frame is 358 x 250, the controls 46 px tall, 10 px from its foot; a note is the frame's width less 16.
  const { parts, frame, view, part, on } = await firstView(358);
  const controls = [{ left: 10, top: 194, width: 152, height: 46 }, { left: 258, top: 194, width: 90, height: 46 }];
  for (const id of ['fleet', 'canary', 'build']) {
    const pins = placeCommentPins(on(id, 3), parts, view, frame);
    const face = partFace(part(id), view);
    for (const pin of pins) {
      const note = placeNativeNote(pinBox(pin), face, 342, 88, frame.width, frame.height, pins.map(pinBox), controls, othersWords(part(id), parts, view));
      const card = { left: note.left, top: note.top, width: 342, height: 88 };
      for (const control of controls) expect(overlapArea(card, control)).toBe(0);
      const dy = note.pan ?? 0;
      expect(dy).toBeLessThanOrEqual(0);
      expect(overlapArea(card, { ...face, top: face.top + dy })).toBe(0);
      expect(overlapArea(card, { ...pinBox(pin), top: pinBox(pin).top + dy })).toBe(0);
      // The part and its pin are still in the frame after the move.
      expect(Math.min(face.top, pin.y - PIN_SIZE / 2) + dy).toBeGreaterThanOrEqual(0);
    }
  }
});

test('on a phone, a tall note on a part whose pin sits under it still leaves the whole part in view above the note', async () => {
  // Before, the drawing moved until the pin reached the top, so a part above its pin went off the frame (10 of 43 px showed).
  const { parts, frame, view, part, on } = await firstView(358);
  const controls = [{ left: 10, top: 194, width: 152, height: 46 }, { left: 258, top: 194, width: 90, height: 46 }];
  for (const id of ['schedule', 'canary', 'fleet']) {
    const [pin] = placeCommentPins(on(id, 1), parts, view, frame);
    const face = partFace(part(id), view);
    for (const height of [88, 120, 140]) {
      const note = placeNativeNote(pinBox(pin), face, 342, height, frame.width, frame.height, [pinBox(pin)], controls, othersWords(part(id), parts, view));
      const dy = note.pan ?? 0;
      const top = Math.min(face.top, pin.y - PIN_SIZE / 2) + dy;
      const bottom = Math.max(face.top + face.height, pin.y + PIN_SIZE / 2) + dy;
      if (bottom - top <= note.top - 18) {
        // Room for the part and its pin above the note: both show, whole.
        expect(top).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeLessThanOrEqual(note.top);
      } else {
        // Too tall for that: its top stays in view.
        expect(top).toBeGreaterThanOrEqual(0);
      }
    }
  }
});
