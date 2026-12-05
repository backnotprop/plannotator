/**
 * Excalidraw drawings in the diagram viewer: the host's slot and the finder.
 *
 * The ui package does not carry Excalidraw. A host that does (the Inbox, for
 * a thread's canvas) registers a loader here (`setExcalidrawDrawing`) that
 * resolves, lazily, to a function turning a `.excalidraw` file's text into
 * svg markup. The markup then goes through the same sanitizer as every other
 * diagram (`diagram-render.ts`), so nothing in the file runs and nothing loads
 * from another host. Until a host registers, no block is drawn as a drawing
 * (`excalidrawDrawingsOn`), so plan review, annotate and code review are
 * unchanged.
 *
 * The svg the host draws carries one invisible hit shape per part, on top of
 * the drawing, with the part named in `data-excalidraw-*` attributes (the
 * element's key in the file, `excalidrawPartKey`; its kind for the viewer; its
 * words, cut to the anchor's cap). The finder reads only those attributes; it
 * never reads the drawing.
 */
import { diagramWholeSourceLines, type DiagramTarget, type DiagramTargetKind } from '@plannotator/core/diagram-anchor';
import { excalidrawElementLine } from '@plannotator/core/excalidraw-file';
import type { DiagramFinder } from './diagram-anchor';

/** Turns a file's text into svg markup for the page's light or dark theme; null when the text is not a drawing. */
export type ExcalidrawDraw = (source: string, dark: boolean) => Promise<string | null>;
export type ExcalidrawDrawingLoader = () => Promise<ExcalidrawDraw>;

let loader: ExcalidrawDrawingLoader | null = null;
let pending: Promise<ExcalidrawDraw> | null = null;

/** Register (or, with null, remove) the host's drawing. */
export function setExcalidrawDrawing(next: ExcalidrawDrawingLoader | null): void {
  loader = next;
  pending = null;
}

/** Whether a host registered a drawing: without one an `excalidraw` block stays text. */
export function excalidrawDrawingsOn(): boolean {
  return loader !== null;
}

/** The host's draw function; a failed load is dropped so the next call tries again. */
export function loadExcalidrawDrawing(): Promise<ExcalidrawDraw> {
  if (loader === null) return Promise.reject(new Error('No Excalidraw drawing is registered.'));
  if (pending === null) {
    const attempt = loader().catch((error: unknown) => {
      if (pending === attempt) pending = null;
      throw error;
    });
    pending = attempt;
  }
  return pending;
}

/** The attributes a hit shape carries. */
export const EXCALIDRAW_PART_ATTR = 'data-excalidraw-part';
export const EXCALIDRAW_ID_ATTR = 'data-excalidraw-id';
export const EXCALIDRAW_LABEL_ATTR = 'data-excalidraw-label';

const PART_KINDS: ReadonlySet<string> = new Set<DiagramTargetKind>(['node', 'edge', 'cluster']);

/** The first part of this kind (any kind when null) whose attribute is exactly `value`: compared, never put in a selector. */
function partWith(svg: Element, kind: string | null, name: string, value: string): Element | null {
  for (const part of Array.from(svg.querySelectorAll(`[${EXCALIDRAW_PART_ATTR}]`))) {
    if ((kind === null || part.getAttribute(EXCALIDRAW_PART_ATTR) === kind) && part.getAttribute(name) === value) return part;
  }
  return null;
}

export const EXCALIDRAW_FINDER: DiagramFinder = {
  targetSelector: `[${EXCALIDRAW_PART_ATTR}]`,
  targetFromElement(_svg, el) {
    const part = el.closest(`[${EXCALIDRAW_PART_ATTR}]`);
    const kind = part?.getAttribute(EXCALIDRAW_PART_ATTR) ?? '';
    const id = part?.getAttribute(EXCALIDRAW_ID_ATTR) ?? '';
    if (part === null || part === undefined || !PART_KINDS.has(kind) || id === '') return null;
    return { family: 'excalidraw', kind: kind as DiagramTargetKind, id, label: part.getAttribute(EXCALIDRAW_LABEL_ATTR) ?? '' } satisfies DiagramTarget;
  },
  findTarget(svg, target) {
    if (target.kind === 'diagram') return null;
    if (target.id !== undefined) {
      const byId = partWith(svg, null, EXCALIDRAW_ID_ATTR, target.id);
      if (byId !== null) return byId;
    }
    if (target.label === '') return null;
    return partWith(svg, target.kind, EXCALIDRAW_LABEL_ATTR, target.label);
  },
  sourceLine(source, target) {
    if (target.kind === 'diagram') return diagramWholeSourceLines(source);
    return target.id === undefined ? null : excalidrawElementLine(source, target.id);
  },
};
