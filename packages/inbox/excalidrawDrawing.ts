/**
 * An attached `.excalidraw` file drawn as its drawing, view-only, in the diagram
 * viewer (issue #4441). Loaded only when such a file opens (configureUI.ts
 * registers it with ui's slot), so the window's first chunk does not carry it;
 * the Excalidraw it uses is the one a thread's canvas already ships.
 *
 * The file is data: `parseExcalidrawFile` checks it (size and element caps)
 * and drops what could load from another host (links, pictures that are not
 * `data:` pictures). Excalidraw's own `exportToSvg` draws the svg, a static
 * picture, never an editor. Its drawing fonts come from the Inbox's own pack
 * (`/assets/excalidraw/`, as for the canvas). In the light theme its default
 * ink and paper take the page's colours; in the dark theme it is drawn the way
 * Excalidraw (and so the canvas) draws dark, its own colour filter, so a label
 * on a pale fill stays readable. Over the drawing, one
 * invisible hit shape per part names the part (`data-excalidraw-*`, read by
 * ui's `EXCALIDRAW_FINDER`): its element id, its kind (a frame is a cluster,
 * an arrow or a line an edge, anything else a node) and its words.
 */
import { exportToCanvas, exportToSvg, getCommonBounds, restoreElements } from '@excalidraw/excalidraw';
import { EXCALIDRAW_KEY_MAX_CHARS, excalidrawPartKey, parseExcalidrawFile } from '@plannotator/core/excalidraw-file';
import { thingsOf, type Thing } from '@plannotator/shared/inbox/canvas/reading';
import type { CanvasScene } from '@plannotator/shared/inbox/canvas/scene';
import {
  EXCALIDRAW_ID_ATTR,
  EXCALIDRAW_LABEL_ATTR,
  EXCALIDRAW_PART_ATTR,
} from '@plannotator/ui/utils/excalidraw';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PADDING = 16;
/** A line's or an arrow's hit stroke, as wide as a diagram edge's (`EDGE_HIT_STROKE_WIDTH`). */
const LINE_HIT_WIDTH = 14;

type Element = ReturnType<typeof restoreElements>[number];

/** Excalidraw's default ink and paper, which the page's colours replace. */
const INK = new Set(['#1e1e1e', '#000', '#000000', 'black']);
const PAPER = new Set(['#fff', '#ffffff', 'white']);

function takePageColours(svg: SVGSVGElement): void {
  for (const el of Array.from(svg.querySelectorAll('[stroke], [fill]'))) {
    for (const name of ['stroke', 'fill']) {
      const value = el.getAttribute(name)?.trim().toLowerCase();
      if (value === undefined) continue;
      if (INK.has(value)) el.setAttribute(name, 'var(--foreground)');
      else if (PAPER.has(value)) el.setAttribute(name, 'var(--background)');
    }
  }
}

/** The part kind the viewer knows a thing by. */
function partKind(type: string): 'node' | 'edge' | 'cluster' {
  if (type === 'frame' || type === 'magicframe') return 'cluster';
  if (type === 'arrow' || type === 'line') return 'edge';
  return 'node';
}

/** A part's words: a shape's label, an arrow's label, else its two ends' words ("Build → Publish"). */
function partLabel(thing: Thing | undefined, byThingId: Map<string, Thing>): string {
  if (thing === undefined) return '';
  if (thing.words !== '') return thing.words;
  if (thing.kind !== 'arrow' && thing.kind !== 'line') return '';
  const from = thing.from ? byThingId.get(thing.from.id)?.words ?? '' : '';
  const to = thing.to ? byThingId.get(thing.to.id)?.words ?? '' : '';
  return from !== '' && to !== '' ? `${from} → ${to}` : '';
}

function hitShape(doc: Document, el: Element, offsetX: number, offsetY: number): SVGElement {
  const x = el.x + offsetX;
  const y = el.y + offsetY;
  const degrees = (180 * (el.angle ?? 0)) / Math.PI;
  if ((el.type === 'arrow' || el.type === 'line') && 'points' in el && Array.isArray(el.points) && el.points.length > 1) {
    const points = el.points as readonly (readonly [number, number])[];
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px} ${py}`).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'transparent');
    path.setAttribute('stroke-width', String(LINE_HIT_WIDTH));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('transform', `translate(${x} ${y}) rotate(${degrees} ${el.width / 2} ${el.height / 2})`);
    return path;
  }
  const rect = doc.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('width', String(Math.max(1, Math.abs(el.width))));
  rect.setAttribute('height', String(Math.max(1, Math.abs(el.height))));
  rect.setAttribute('fill', 'transparent');
  rect.setAttribute('transform', `translate(${x} ${y}) rotate(${degrees} ${Math.abs(el.width) / 2} ${Math.abs(el.height) / 2})`);
  return rect;
}

/** The file's text as svg markup: the drawing, then its hit shapes. Null when the text is not a drawing. */
export async function drawExcalidraw(source: string, dark: boolean): Promise<string | null> {
  const file = parseExcalidrawFile(source);
  if (file === null) return null;
  const elements = restoreElements(file.elements as never, null).filter((el) => !el.isDeleted);
  if (elements.length === 0) return null;
  const files = file.files as never;

  // The drawing fonts its words use, from the Inbox's own pack, put in the page before the svg is drawn: the svg
  // names them and the page draws them (exportToSvg's own copy of a font sits in a <style> the sanitizer drops).
  const words = elements.filter((el) => el.type === 'text');
  if (words.length > 0) {
    try {
      await exportToCanvas({ elements: words, files: {}, maxWidthOrHeight: 1 });
    } catch {
      // Without its font a word is drawn in the page's.
    }
  }

  const svg = await exportToSvg({
    elements,
    // Dark: Excalidraw's own dark drawing (its colour filter on the svg), as the thread's canvas shows it in dark.
    appState: { exportBackground: false, exportWithDarkMode: dark },
    files,
    exportPadding: PADDING,
    renderEmbeddables: false,
    skipInliningFonts: true,
  });
  if (!dark) takePageColours(svg);

  // Where exportToSvg put the scene: its root elements' bounds, less the padding (exportToSvg's own sum).
  const frames = new Set(elements.filter((el) => el.type === 'frame' || el.type === 'magicframe').map((el) => el.id));
  const roots = elements.filter((el) => frames.has(el.id) || !el.frameId || !frames.has(el.frameId));
  const [minX, minY] = getCommonBounds(roots);
  const offsetX = -minX + PADDING;
  const offsetY = -minY + PADDING;

  const scene = { type: 'excalidraw', version: 2, source: '', elements, appState: {}, files: {} } as unknown as CanvasScene;
  const things = thingsOf(scene);
  const thingOf = new Map<string, Thing>();
  const byThingId = new Map<string, Thing>();
  // Two elements with one id: the first is the part (as `excalidrawElementLine` names the first's line), later ones
  // are drawn but take no comment.
  for (const thing of things) {
    if (!byThingId.has(thing.id)) byThingId.set(thing.id, thing);
    for (const id of thing.elementIds) if (!thingOf.has(id)) thingOf.set(id, thing);
  }

  const doc = svg.ownerDocument;
  const layer = doc.createElementNS(SVG_NS, 'g');
  const byId = new Map<string, Element>();
  for (const el of elements) if (!byId.has(el.id)) byId.set(el.id, el);
  // The part each key names: one element, or one sketch whose strokes all carry its first stroke's key.
  const claimed = new Map<string, unknown>();
  // Frames first: a part inside one is on top of it.
  const ordered = [...elements.filter((el) => frames.has(el.id)), ...elements.filter((el) => !frames.has(el.id))];
  for (const el of ordered) {
    // A shape's own words are the shape.
    if (el.type === 'text' && 'containerId' in el && el.containerId && byId.has(el.containerId)) continue;
    const thing = thingOf.get(el.id);
    // A label beside its short arrow is that arrow's (reading.ts `besideOf`); strokes drawn together are one sketch,
    // named by its first stroke.
    const sketch = thing?.kind === 'sketch';
    if (thing !== undefined && !sketch && thing.elementIds[0] !== el.id) continue;
    if (!sketch && byId.get(el.id) !== el) continue;
    const key = excalidrawPartKey(sketch ? thing.elementIds[0]! : el.id);
    const owner = sketch ? thing : el;
    if ((claimed.get(key) ?? owner) !== owner) continue;
    claimed.set(key, owner);
    const hit = hitShape(doc, el, offsetX, offsetY);
    hit.setAttribute(EXCALIDRAW_PART_ATTR, partKind(el.type));
    hit.setAttribute(EXCALIDRAW_ID_ATTR, key);
    hit.setAttribute(EXCALIDRAW_LABEL_ATTR, partLabel(thing, byThingId).slice(0, EXCALIDRAW_KEY_MAX_CHARS));
    layer.appendChild(hit);
  }
  svg.appendChild(layer);
  return new XMLSerializer().serializeToString(svg);
}
