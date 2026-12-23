/**
 * The Excalidraw entry of the renderer slot, with a stand-in host drawing (the
 * real one needs Excalidraw and a browser). What regresses if these fail:
 * - a drawing reaches the page with a reference to another host (a picture's
 *   `href`, a link), so opening a file makes a network request or navigates,
 *   whatever the remote-loads policy says;
 * - a host's hit shape does not resolve to a part named by the element id
 *   with its words, or a comment's anchor does not come back to the same part
 *   (restore by id, then by words) and to the file line of that id;
 * - without a registered drawing the Viewer would try to draw (the gate);
 * - an id with a control character or a quote breaks the selector, so the drawing turns into an error notice.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { installInertDiagramSvgParser } from '../test-setup/diagramSvg';
import { buildDiagramAnchorValue, diagramAnchorLocationLine, parseDiagramAnchor } from './diagram-anchor';
import { diagramFinder, renderDiagram } from './diagram-render';
import { EXCALIDRAW_FINDER, excalidrawDrawingsOn, setExcalidrawDrawing } from './excalidraw';

const hasDom = typeof document !== 'undefined';
const THEME = { colorTheme: 'plannotator', mode: 'light' } as const;
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const SOURCE = ['{', '  "type": "excalidraw",', '  "elements": [', '    {', '      "id": "box-build",', '      "type": "rectangle"', '    }', '  ]', '}'].join('\n');

const MARKUP = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 400 200" width="400" height="200">
  <a href="https://example.test/track"><rect x="0" y="0" width="10" height="10"/></a>
  <image href="https://example.test/pixel.png" width="10" height="10"/>
  <image xlink:href="//example.test/pixel.png" width="10" height="10"/>
  <image href="${PNG}" width="10" height="10"/>
  <g>
    <rect data-excalidraw-part="node" data-excalidraw-id="box-build" data-excalidraw-label="Build" x="16" y="16" width="120" height="60" fill="transparent"/>
    <path data-excalidraw-part="edge" data-excalidraw-id="arrow-1" data-excalidraw-label="Build → Publish" d="M140 46 L240 46" stroke="transparent"/>
    <rect data-excalidraw-part="node" data-excalidraw-id="blob-1" data-excalidraw-label="" x="16" y="120" width="60" height="60" fill="transparent"/>
  </g>
</svg>`;

let restoreParser: (() => void) | null = null;
beforeAll(() => {
  if (hasDom) restoreParser = installInertDiagramSvgParser();
});
afterAll(() => {
  restoreParser?.();
  setExcalidrawDrawing(null);
});

describe.skipIf(!hasDom)('the Excalidraw drawing in the diagram viewer', () => {
  test('nothing is drawn until a host registers its drawing', () => {
    setExcalidrawDrawing(null);
    expect(excalidrawDrawingsOn()).toBe(false);
  });

  test('a drawing keeps no reference to another host, and keeps a data: picture', async () => {
    setExcalidrawDrawing(async () => async () => MARKUP);
    const result = await renderDiagram('excalidraw', 'excalidraw-block-0', SOURCE, THEME);
    if (result.ok === false) throw new Error(result.message);
    const refs = Array.from(result.svgNode.querySelectorAll('*')).flatMap((el) =>
      Array.from(el.attributes).filter((a) => /^(?:xlink:)?href$|^src$/i.test(a.name)).map((a) => a.value),
    );
    expect(refs.filter((value) => !value.startsWith('#') && !value.startsWith('data:image/png'))).toEqual([]);
    expect(refs).toContain(PNG);
  });

  test('a host that fails to load gives a value, never a throw', async () => {
    setExcalidrawDrawing(() => Promise.reject(new Error('chunk gone')));
    const result = await renderDiagram('excalidraw', 'excalidraw-block-0', SOURCE, THEME);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.runtimeUnavailable).toBe(true);
  });

  test('a shape resolves to its element id and words, and its anchor comes back to it and to its line', async () => {
    setExcalidrawDrawing(async () => async () => MARKUP);
    const result = await renderDiagram('excalidraw', 'excalidraw-block-0', SOURCE, THEME);
    if (result.ok === false) throw new Error(result.message);
    const svg = result.svgNode;
    expect(diagramFinder('excalidraw')).toBe(EXCALIDRAW_FINDER);
    const hit = svg.querySelector('[data-excalidraw-id="box-build"]')!;
    const target = EXCALIDRAW_FINDER.targetFromElement(svg, hit, 'excalidraw-block-0');
    expect(target).toEqual({ family: 'excalidraw', kind: 'node', id: 'box-build', label: 'Build' });
    const anchor = parseDiagramAnchor(JSON.parse(JSON.stringify(buildDiagramAnchorValue(target!, EXCALIDRAW_FINDER.sourceLine(SOURCE, target!)))));
    expect(anchor).not.toBeNull();
    expect(diagramAnchorLocationLine(anchor!)).toBe('Diagram node Build (box-build), line 5');
    expect(result.findTarget(svg, anchor!, 'excalidraw-block-0')).toBe(hit);
    // The id gone (the shape redrawn with a new id): its words still find it.
    expect(result.findTarget(svg, { ...anchor!, id: 'renamed' }, 'excalidraw-block-0')).toBe(hit);
    const arrow = EXCALIDRAW_FINDER.targetFromElement(svg, svg.querySelector('[data-excalidraw-id="arrow-1"]')!, 'excalidraw-block-0');
    expect(arrow).toMatchObject({ kind: 'edge', id: 'arrow-1', label: 'Build → Publish' });
  });

  test('a part whose id or words hold a carriage return, a quote and a bracket is still found, never a throw', async () => {
    setExcalidrawDrawing(async () => async () => MARKUP);
    const result = await renderDiagram('excalidraw', 'excalidraw-block-0', SOURCE, THEME);
    if (result.ok === false) throw new Error(result.message);
    const svg = result.svgNode;
    const odd = 'a\r"]\f\\b\n';
    const hit = svg.querySelector('[data-excalidraw-id="blob-1"]')!;
    hit.setAttribute('data-excalidraw-id', odd);
    hit.setAttribute('data-excalidraw-label', odd);
    expect(EXCALIDRAW_FINDER.findTarget(svg, { family: 'excalidraw', kind: 'node', id: odd, label: '' }, 'excalidraw-block-0')).toBe(hit);
    expect(EXCALIDRAW_FINDER.findTarget(svg, { family: 'excalidraw', kind: 'node', id: 'gone', label: odd }, 'excalidraw-block-0')).toBe(hit);
  });
});
