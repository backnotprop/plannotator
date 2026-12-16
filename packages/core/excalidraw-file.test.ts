/**
 * An attached `.excalidraw` file is untrusted data. What regresses if these fail:
 * - a file over the size or element cap, or one that is not a drawing, is drawn
 *   anyway (the window would hang on it) instead of being shown as its text;
 * - a link on an element survives into the drawing (a click would navigate);
 * - a picture that names another host (or an svg picture, which can reference)
 *   reaches the drawing, so opening the file makes a network request;
 * - a comment's line does not land on the element's own `"id"` line in the file (an arrow named by the line of a
 *   shape's `boundElements` entry), or a one-line file names "line 1" for every part;
 * - an id too long for an anchor loses its part; a file with nothing Excalidraw draws is handed to the drawing.
 */
import { describe, expect, test } from 'bun:test';
import {
  EXCALIDRAW_KEY_MAX_CHARS,
  EXCALIDRAW_MAX_CHARS,
  EXCALIDRAW_MAX_ELEMENTS,
  excalidrawElementLine,
  excalidrawPartKey,
  isExcalidrawDrawable,
  parseExcalidrawFile,
} from './excalidraw-file';

const box = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 100, height: 40, ...extra });
const drawing = (elements: unknown[], files: Record<string, unknown> = {}) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements, appState: {}, files }, null, 2);

describe('parseExcalidrawFile', () => {
  test('a drawing parses; deleted elements are left out', () => {
    const file = parseExcalidrawFile(drawing([box('build'), box('gone', { isDeleted: true })]));
    expect(file?.elements.map((el) => el.id)).toEqual(['build']);
  });

  test('not a drawing, or past a cap, is null (shown as text)', () => {
    expect(parseExcalidrawFile('{ not json')).toBeNull();
    expect(parseExcalidrawFile(JSON.stringify({ type: 'something-else', elements: [] }))).toBeNull();
    expect(parseExcalidrawFile(JSON.stringify({ type: 'excalidraw', elements: 'nope' }))).toBeNull();
    expect(parseExcalidrawFile(drawing([{ type: 'rectangle' }]))).toBeNull();
    const many = Array.from({ length: EXCALIDRAW_MAX_ELEMENTS + 1 }, (_, i) => ({ id: `e${i}`, type: 'line' }));
    expect(parseExcalidrawFile(JSON.stringify({ type: 'excalidraw', elements: many }))).toBeNull();
    const long = drawing([box('big', { text: 'x'.repeat(EXCALIDRAW_MAX_CHARS) })]);
    expect(parseExcalidrawFile(long)).toBeNull();
  });

  test('links are dropped and only data: pictures that load nothing are kept', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const file = parseExcalidrawFile(
      drawing([box('linked', { link: 'https://example.test/track' })], {
        local: { id: 'local', mimeType: 'image/png', dataURL: png },
        remote: { id: 'remote', mimeType: 'image/png', dataURL: 'https://example.test/pixel.png' },
        svg: { id: 'svg', mimeType: 'image/svg+xml', dataURL: 'data:image/svg+xml;base64,PHN2Zy8+' },
        scheme: { id: 'scheme', mimeType: 'image/png', dataURL: '//example.test/pixel.png' },
      }),
    );
    expect(file?.elements[0]?.link).toBeNull();
    expect(Object.keys(file?.files ?? {})).toEqual(['local']);
    expect(file?.files.local?.dataURL).toBe(png);
  });
});

describe('excalidrawElementLine', () => {
  test('names the line of the element id, not a binding that mentions it', () => {
    const text = drawing([
      { id: 'arrow-1', type: 'arrow', startBinding: { elementId: 'build' }, endBinding: { elementId: 'publish' } },
      box('build'),
      box('publish'),
    ]);
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.includes('"id": "build"')) + 1;
    expect(excalidrawElementLine(text, 'build')).toEqual([at, at]);
    expect(excalidrawElementLine(text, 'missing')).toBeNull();
  });

  test('a long run of spaces inside the file does not slow the line lookup', () => {
    const text = `{${' '.repeat(400_000)}"type": "excalidraw",\n"elements": [\n{\n"id": "build", "type": "rectangle"\n}\n]\n}`;
    const began = performance.now();
    expect(excalidrawElementLine(text, 'build')).toEqual([4, 4]);
    expect(performance.now() - began).toBeLessThan(2_000);
  });

  // Excalidraw's own serializer: shapes before the arrow between them, each listing the arrow in `boundElements`.
  const SAVED = drawing([
    box('build', { boundElements: [{ type: 'arrow', id: 'arrow-1' }] }),
    box('publish', { boundElements: [{ type: 'arrow', id: 'arrow-1' }] }),
    { id: 'arrow-1', type: 'arrow', startBinding: { elementId: 'build' }, endBinding: { elementId: 'publish' }, customData: { id: 'arrow-1' } },
  ]);
  const ownLine = (text: string, element: number) => {
    const lines = text.split('\n');
    const opens = lines.flatMap((line, i) => (line === '    {' ? [i] : []));
    return opens[element]! + 2;
  };

  test("an arrow stored after the shapes that list it names its own id's line, not a shape's boundElements", () => {
    expect(excalidrawElementLine(SAVED, 'arrow-1')).toEqual([ownLine(SAVED, 2), ownLine(SAVED, 2)]);
    expect(excalidrawElementLine(SAVED, 'publish')).toEqual([ownLine(SAVED, 1), ownLine(SAVED, 1)]);
    // The same, however the file is laid out.
    const tabs = JSON.stringify(JSON.parse(SAVED), null, '\t');
    const tabLine = tabs.split('\n').findIndex((line) => line === '\t\t\t"id": "arrow-1",') + 1;
    expect(excalidrawElementLine(tabs, 'arrow-1')).toEqual([tabLine, tabLine]);
  });

  test('a one-line file names no line (every element would be line 1)', () => {
    expect(excalidrawElementLine(JSON.stringify(JSON.parse(SAVED)), 'arrow-1')).toBeNull();
    expect(excalidrawElementLine(`${JSON.stringify(JSON.parse(SAVED))}\n`, 'build')).toBeNull();
  });

  test('two elements with one id: the first is named', () => {
    const text = drawing([box('twin'), box('twin', { x: 300 })]);
    expect(excalidrawElementLine(text, 'twin')).toEqual([ownLine(text, 0), ownLine(text, 0)]);
  });

  test('an id longer than an anchor keeps is named by a stable key of that length, and the key finds its line', () => {
    const long = `shape-${'x'.repeat(600)}`;
    const key = excalidrawPartKey(long);
    expect(key.length).toBeLessThanOrEqual(EXCALIDRAW_KEY_MAX_CHARS);
    expect(excalidrawPartKey(long)).toBe(key);
    expect(excalidrawPartKey(`shape-${'x'.repeat(599)}y`)).not.toBe(key);
    expect(excalidrawPartKey('build')).toBe('build');
    const text = drawing([box('build'), box(long)]);
    expect(excalidrawElementLine(text, key)).toEqual([ownLine(text, 1), ownLine(text, 1)]);
  });
});

describe('isExcalidrawDrawable', () => {
  test('only a drawing with an element Excalidraw draws is drawn', () => {
    expect(isExcalidrawDrawable(drawing([box('build')]))).toBe(true);
    expect(isExcalidrawDrawable('{ "type": "excalidraw", "elements": [')).toBe(false);
    expect(isExcalidrawDrawable(drawing([]))).toBe(false);
    expect(isExcalidrawDrawable(drawing([{ id: 'w', type: 'widget' }, { id: 's', type: 'selection' }]))).toBe(false);
  });
});
