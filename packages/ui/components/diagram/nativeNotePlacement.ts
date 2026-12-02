import type { ScreenRect } from '../../utils/diagram-projection';

type Point = { left: number; top: number };
/** Where the note goes; `pan`, when set, is how many pixels the drawing should move down (negative: up) to show its part. */
export type NotePlace = Point & { pan?: number };

function overlap(left: number, top: number, width: number, height: number, box: ScreenRect) {
  const w = Math.min(left + width, box.left + box.width) - Math.max(left, box.left);
  const h = Math.min(top + height, box.top + box.height) - Math.max(top, box.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Open a comment's note beside the part it is about, on the side with room, inside the frame. It never covers
 * the part itself (its words), and it keeps clear of the pins and the canvas controls; among the places that do,
 * the one over the least of the other parts' words (`others`) wins, then the one nearest the pin. Where nothing is
 * clear (a frame smaller than the note), the least covered place wins, the part counting most.
 */
export function placeNativeNote(pin: ScreenRect, part: ScreenRect, width: number, height: number, roomWidth: number, roomHeight: number,
  pins: readonly ScreenRect[], controls: readonly ScreenRect[], others: readonly ScreenRect[] = []): NotePlace {
  const obstacles = [...pins, ...controls];
  const edge = 8, gap = 10;
  const partRight = part.left + part.width, partBottom = part.top + part.height;
  const ys = [pin.top, part.top, pin.top + (pin.height - height) / 2, partBottom - height];
  const xs = [part.left, pin.left + (pin.width - width) / 2, partRight - width, pin.left + pin.width - width];
  const candidates: Point[] = [];
  for (const y of ys) candidates.push({ left: partRight + gap, top: y }, { left: part.left - width - gap, top: y });
  for (const x of xs) candidates.push({ left: x, top: partBottom + gap }, { left: x, top: part.top - height - gap });
  // A pin that stands just outside the part's corner: the note can also open beside or under that pin.
  for (const y of ys) candidates.push({ left: pin.left + pin.width + gap, top: y });
  for (const x of xs) candidates.push({ left: x, top: pin.top + pin.height + gap }, { left: x, top: pin.top - height - gap });
  // A frame that hugs its drawing can be too short for the note under or over its part: the frame's head, past the
  // parts between, may be the one place off the neighbours' words.
  for (const x of xs) candidates.push({ left: x, top: edge });

  let best = { left: edge, top: edge };
  let bestScore = Infinity, bestCovered = Infinity;
  for (const candidate of candidates) {
    const left = Math.max(edge, Math.min(candidate.left, roomWidth - width - edge));
    const top = Math.max(edge, Math.min(candidate.top, roomHeight - height - edge));
    const onPart = overlap(left, top, width, height, part);
    let covered = 0;
    for (const box of obstacles) covered += overlap(left, top, width, height, box);
    // A square pixel of a neighbour's words weighs as much as 10 px further from the pin.
    let neighbours = 0;
    for (const box of others) neighbours += overlap(left, top, width, height, box);
    const distance = Math.hypot(Math.max(0, left - pin.left - pin.width, pin.left - left - width), Math.max(0, top - pin.top - pin.height, pin.top - top - height));
    const score = onPart * 1e7 + covered * 1e5 + neighbours * 10 + distance;
    if (score < bestScore) { bestScore = score; bestCovered = onPart * 1e7 + covered * 1e5; best = { left, top }; }
  }
  // A frame too short for a clear place: a note as wide as the frame (a phone) sits like a sheet, never over the
  // controls: at the frame's head where that leaves the part and the pins clear, else just above the controls. If the
  // part or its pin would be under it there, `pan` says how far to move the drawing up so they show above it.
  if (bestCovered >= 1e5 && width >= roomWidth - edge * 2 - 1) {
    const marks = [part, pin, ...pins];
    const clearAt = (top: number) => marks.every(box => overlap(edge, top, width, height, box) === 0);
    const foot = Math.min(roomHeight, ...controls.map(c => c.top)) - height - edge;
    if (clearAt(edge)) return { left: edge, top: edge };
    if (foot >= edge) {
      if (clearAt(foot)) return { left: edge, top: foot };
      const top = Math.min(part.top, pin.top), bottom = Math.max(part.top + part.height, pin.top + pin.height);
      // Above the note with a gap; a part too tall for that keeps its top (or its pin's, if higher) in view.
      const pan = bottom - top <= foot - gap - edge ? foot - gap - bottom : edge - top;
      return { left: edge, top: foot, pan: Math.min(0, pan) };
    }
  }
  return best;
}
