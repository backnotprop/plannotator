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

/**
 * The 1-based line of the file that holds the element's id (`"id": "<id>"`),
 * so a comment's line lands on the element in the text; null when no line
 * does. Plain string search, never a pattern built from the id.
 */
export function excalidrawElementLine(text: string, id: string): readonly [number, number] | null {
  if (id === '') return null;
  const quoted = JSON.stringify(id);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (let at = line.indexOf(quoted); at !== -1; at = line.indexOf(quoted, at + 1)) {
      if (/"id"\s*:\s*$/u.test(line.slice(0, at))) return [i + 1, i + 1];
    }
  }
  return null;
}
