/**
 * An `.excalidraw` file read as data, never as code: the pure, browser-safe
 * half of drawing one in a diagram viewer (the Inbox draws an attached
 * `.excalidraw` file as its drawing, view-only).
 *
 * The file is untrusted. It is parsed once with caps on its size and its
 * element count; nothing in it runs; and nothing in it may make the page ask
 * another host for anything: an element's `link` is dropped (a drawing never
 * navigates), and a picture is kept only when its bytes are inside the file as
 * a `data:` picture the browser draws without loading (PNG, JPEG, GIF, WebP,
 * AVIF; an SVG picture can reference, so it is dropped). A file that fails any
 * check is `null`, and its reader shows the file's text as before.
 */

/** The longest file drawn, in characters (a larger one is shown as its text). */
export const EXCALIDRAW_MAX_CHARS = 8_000_000;
/** The most elements drawn (a file with more is shown as its text). */
export const EXCALIDRAW_MAX_ELEMENTS = 10_000;

/** One element of the file, as the file has it (only `id` and `type` are checked). */
export type ExcalidrawFileElement = Record<string, unknown> & { readonly id: string; readonly type: string };

export interface ExcalidrawFile {
  readonly elements: ExcalidrawFileElement[];
  /** Pictures by file id: only `data:` pictures that load nothing. */
  readonly files: Record<string, { readonly id: string; readonly mimeType: string; readonly dataURL: string }>;
}

/** A `data:` picture a browser draws without loading anything (the diagram sanitizer's rule). */
const LOCAL_PICTURE = /^data:image\/(?:png|jpeg|gif|webp|avif)[;,]/u;

/** The file, checked and stripped; null when it is not an Excalidraw drawing within the caps. */
export function parseExcalidrawFile(text: string): ExcalidrawFile | null {
  if (typeof text !== 'string' || text.length > EXCALIDRAW_MAX_CHARS) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const scene = raw as Record<string, unknown>;
  if (scene.type !== 'excalidraw' || !Array.isArray(scene.elements)) return null;
  if (scene.elements.length > EXCALIDRAW_MAX_ELEMENTS) return null;
  const elements: ExcalidrawFileElement[] = [];
  for (const value of scene.elements) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const el = value as Record<string, unknown>;
    if (typeof el.id !== 'string' || el.id === '' || typeof el.type !== 'string') return null;
    if (el.isDeleted === true) continue;
    elements.push({ ...el, id: el.id, type: el.type, link: null });
  }
  const files: Record<string, { id: string; mimeType: string; dataURL: string }> = {};
  if (typeof scene.files === 'object' && scene.files !== null && !Array.isArray(scene.files)) {
    for (const [key, value] of Object.entries(scene.files as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) continue;
      const file = value as Record<string, unknown>;
      const dataURL = typeof file.dataURL === 'string' ? file.dataURL.trim() : '';
      if (!LOCAL_PICTURE.test(dataURL.toLowerCase())) continue;
      const mimeType = dataURL.slice(5, dataURL.search(/[;,]/u)).toLowerCase();
      files[key] = { id: key, mimeType, dataURL };
    }
  }
  return { elements, files };
}

/** The element types Excalidraw draws (its `restoreElements` drops any other). */
const DRAWN_TYPES: ReadonlySet<string> = new Set([
  'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'draw', 'freedraw', 'text', 'image', 'frame', 'magicframe', 'iframe', 'embeddable',
]);

/** Whether the text is a drawing within the caps with at least one element Excalidraw draws; else it is shown as its text. */
export function isExcalidrawDrawable(text: string): boolean {
  return parseExcalidrawFile(text)?.elements.some((el) => DRAWN_TYPES.has(el.type)) ?? false;
}

/** The longest part key: the diagram anchor's own cap (`MAX_DIAGRAM_ANCHOR_STRING_LENGTH`), so a saved key is never cut. */
export const EXCALIDRAW_KEY_MAX_CHARS = 400;

/**
 * The key a part of the drawing is named by in a comment: its element id, or, for an id longer than an anchor
 * keeps, the id's start and a digest of the whole, so the comment still finds its part.
 */
export function excalidrawPartKey(id: string): string {
  if (id.length <= EXCALIDRAW_KEY_MAX_CHARS) return id;
  // FNV-1a in two lanes with different seeds: a stable digest, not a security hash.
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < id.length; i += 1) {
    a = Math.imul(a ^ id.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ id.charCodeAt(i), 0x01000193) ^ (b >>> 15);
  }
  const digest = (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  return `${id.slice(0, EXCALIDRAW_KEY_MAX_CHARS - digest.length - 1)}~${digest}`;
}

/**
 * The 1-based line of the file that holds the element's own `"id"` (the first element with that key), so a
 * comment's line lands on the element in the text; null when none does, or when the file is one line (every
 * element would be on line 1). The JSON is walked, never searched: only the `id` key of an object directly in the
 * top-level `elements` array counts, never an id inside a shape's `boundElements` or a binding.
 */
export function excalidrawElementLine(text: string, key: string): readonly [number, number] | null {
  if (key === '' || !text.replace(/\s+$/u, '').includes('\n')) return null;
  // One frame per open object or array: for an object, the last key read and whether a key comes next.
  const stack: { array: boolean; key: string; keyNext: boolean }[] = [];
  let line = 1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') line += 1;
    else if (ch === '{' || ch === '[') stack.push({ array: ch === '[', key: '', keyNext: ch === '{' });
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top && !top.array) top.keyNext = true;
    } else if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const raw = text.slice(i, end + 1);
      const top = stack[stack.length - 1];
      if (top && !top.array && top.keyNext) {
        top.key = raw;
        top.keyNext = false;
      } else if (
        stack.length === 3 && top?.key === '"id"' && !top.array && stack[1]!.array && stack[0]!.key === '"elements"' && !stack[0]!.array
      ) {
        if (excalidrawPartKey(readString(raw)) === key) return [line, line];
      }
      i = end;
    }
  }
  return null;
}

function readString(raw: string): string {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}
