/**
 * An attached `.excalidraw` file is untrusted data. What regresses if these fail:
 * - a file over the size or element cap, or one that is not a drawing, is drawn
 *   anyway (the window would hang on it) instead of being shown as its text;
 * - a link on an element survives into the drawing (a click would navigate);
 * - a picture that names another host (or an svg picture, which can reference)
 *   reaches the drawing, so opening the file makes a network request;
 * - a comment's line does not land on the element's `"id"` line in the file.
 */
import { describe, expect, test } from 'bun:test';
import { EXCALIDRAW_MAX_CHARS, EXCALIDRAW_MAX_ELEMENTS, excalidrawElementLine, parseExcalidrawFile } from './excalidraw-file';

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
});
