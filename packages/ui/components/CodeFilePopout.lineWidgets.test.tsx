/**
 * A host's content under a line (`lineWidgets`) and its bars and tints (`lineDecorations`) on CodeFileView
 * (DOM-gated).
 *
 * What regresses: a widget drawn on the wrong line, before the line's comment cards or one row per widget; new
 * widget content, new decorations or a host's re-render handing Pierre a new `lineAnnotations` array or new
 * options, either of which makes Pierre redraw every line of the file (2,000 lines: a visible stall on each
 * keystroke in a host's card); decorations written into Pierre's `unsafeCSS` for the same reason; or a host
 * that passes neither seeing a row or a stylesheet appear.
 *
 * Pierre's `File` is replaced by a stub that keeps the props it was given and draws each line annotation
 * through the view's `renderAnnotation` inside a `diffs-container` with a shadow root, as Pierre does.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeAnnotation } from '../types';

const hasDom = typeof document !== 'undefined';

interface StubFileProps {
  lineAnnotations?: { lineNumber: number; metadata?: unknown }[];
  renderAnnotation?: (annotation: { lineNumber: number; metadata?: unknown }) => React.ReactNode;
  options?: Record<string, unknown>;
}

let lastProps: StubFileProps = {};
const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
mock.module('@pierre/diffs/react', () => ({
  ...realPierreDiffsReact,
  File: function StubFile(props: StubFileProps) {
    lastProps = props;
    const { lineAnnotations = [], renderAnnotation } = props;
    return (
      <div>
        {React.createElement('diffs-container', { ref: (el: HTMLElement | null) => { if (el && !el.shadowRoot) el.attachShadow({ mode: 'open' }); } })}
        {lineAnnotations.map((a, i) => <div key={i} data-row={a.lineNumber}>{renderAnnotation?.(a)}</div>)}
      </div>
    );
  },
}));

const popoutModule = hasDom ? await import('./CodeFilePopout') : null;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  lastProps = {};
  if (hasDom) document.body.replaceChildren();
});

afterAll(() => {
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

const COMMENT: CodeAnnotation = {
  id: 'a',
  type: 'comment',
  filePath: 'src/worker.ts',
  lineStart: 40,
  lineEnd: 42,
  side: 'new',
  text: 'Keep the flag off.',
  createdAt: 0,
};
const ANNOTATIONS = [COMMENT];

type ViewProps = Partial<React.ComponentProps<NonNullable<typeof popoutModule>['CodeFileView']>>;

async function view(props: ViewProps): Promise<(next: ViewProps) => Promise<void>> {
  const CodeFileView = popoutModule!.CodeFileView;
  host = document.createElement('div');
  document.body.appendChild(host);
  // A host's own callbacks, new on every render, as a host writes them inline.
  const draw = (p: ViewProps) => (
    <CodeFileView filepath="src/worker.ts" contents={'const a = 1;\n'.repeat(60)} annotations={ANNOTATIONS} onAddAnnotation={() => {}} {...p} />
  );
  await act(async () => {
    root = createRoot(host!);
    root.render(draw(props));
  });
  return async (next) => {
    await act(async () => root!.render(draw(next)));
  };
}

const rows = () => [...host!.querySelectorAll<HTMLElement>('[data-row]')];
const sheetText = () => {
  const shadow = host!.querySelector('diffs-container')!.shadowRoot!;
  return [...shadow.adoptedStyleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n');
};

describe.if(hasDom)('CodeFileView lineWidgets', () => {
  test('widgets draw in one row under their line, after its comment cards, in order', async () => {
    await view({
      lineWidgets: [
        { line: 42, content: <span data-w="first" /> },
        { line: 10, content: <span data-w="other" /> },
        { line: 42, content: <span data-w="second" /> },
      ],
    });
    const lines = rows().map((row) => row.getAttribute('data-row'));
    expect(lines).toEqual(['42', '10', '42']);
    const widgetRow = rows()[2];
    expect([...widgetRow.querySelectorAll('[data-w]')].map((el) => el.getAttribute('data-w'))).toEqual(['first', 'second']);
    expect(rows()[0].querySelector('[data-code-annotation-id="a"]')).not.toBeNull();
    // The rows paint above the line numbers, so a widget's marker can sit in the gutter beside its line.
    expect(sheetText()).toContain('[data-line-annotation]');
  });

  test('new content redraws the row but hands Pierre the same rows and options', async () => {
    const rerender = await view({ lineWidgets: [{ line: 42, content: <span data-w="v1" /> }] });
    const before = lastProps;
    await rerender({ lineWidgets: [{ line: 42, content: <span data-w="v2" /> }] });
    expect(host!.querySelector('[data-w="v2"]')).not.toBeNull();
    expect(lastProps.lineAnnotations).toBe(before.lineAnnotations);
    for (const [key, value] of Object.entries(before.options ?? {})) expect(lastProps.options?.[key]).toBe(value);
  });

  test('a line gaining a widget hands Pierre new rows', async () => {
    const rerender = await view({ lineWidgets: [{ line: 42, content: 'x' }] });
    const before = lastProps.lineAnnotations;
    await rerender({ lineWidgets: [{ line: 42, content: 'x' }, { line: 7, content: 'y' }] });
    expect(lastProps.lineAnnotations).not.toBe(before);
    expect(rows().map((row) => row.getAttribute('data-row'))).toEqual(['42', '7', '42']);
  });

  test('a widget\'s state stays with it when widgets come before it, on its line or on a line above', async () => {
    // A draft the host keeps in its widget: its words are its state.
    const Draft = ({ words }: { words: string }) => {
      const [kept] = React.useState(words);
      return <span data-draft={kept} />;
    };
    const drafts = () => [...host!.querySelectorAll('[data-draft]')].map((el) => el.getAttribute('data-draft'));
    const rerender = await view({ annotations: [], lineWidgets: [{ line: 20, key: 'b', content: <Draft words="B" /> }] });
    await rerender({
      annotations: [],
      lineWidgets: [
        { line: 20, key: 'a', content: <Draft words="A" /> },
        { line: 20, key: 'b', content: <Draft words="B" /> },
      ],
    });
    expect(drafts()).toEqual(['A', 'B']);
    await rerender({
      annotations: [],
      lineWidgets: [
        { line: 3, key: 'c', content: <Draft words="C" /> },
        { line: 20, key: 'a', content: <Draft words="A" /> },
        { line: 20, key: 'b', content: <Draft words="B" /> },
      ],
    });
    expect(drafts()).toEqual(['C', 'A', 'B']);
  });

  test('without widgets, only the comment rows are drawn', async () => {
    await view({});
    expect(rows().map((row) => row.getAttribute('data-row'))).toEqual(['42']);
    expect(host!.querySelector('[data-code-line-widget]')).toBeNull();
  });
});

describe.if(hasDom)('CodeFileView lineDecorations', () => {
  test('bars and tints land in a sheet of their own, never in Pierre’s options', async () => {
    const rerender = await view({ lineDecorations: [{ lineStart: 40, lineEnd: 42, bar: 'red', tint: 'blue' }] });
    const before = lastProps;
    expect(sheetText()).toContain('[data-column-number="41"]');
    expect(sheetText()).toContain('[data-line="42"]');
    await rerender({ lineDecorations: [{ lineStart: 5, lineEnd: 5, bar: 'green' }] });
    expect(sheetText()).not.toContain('[data-column-number="41"]');
    expect(sheetText()).toContain('[data-column-number="5"]');
    expect(lastProps.lineAnnotations).toBe(before.lineAnnotations);
    for (const [key, value] of Object.entries(before.options ?? {})) expect(lastProps.options?.[key]).toBe(value);
  });

  test('where runs overlap, the later run’s bar wins; a value that could end the rule is dropped', () => {
    const css = popoutModule!.lineDecorationCss([
      { lineStart: 1, lineEnd: 3, bar: 'red' },
      { lineStart: 3, lineEnd: 3, bar: 'blue' },
      { lineStart: 4, lineEnd: 4, tint: 'red} :host{display:none' },
      { lineStart: 5, lineEnd: 5, tint: 'red /*' },
    ]);
    const rule = (line: number) => css.split('\n').find((r) => r.includes(`[data-column-number="${line}"]`)) ?? '';
    expect(rule(2)).toContain('linear-gradient(red,red)');
    expect(rule(3)).toContain('linear-gradient(blue,blue)');
    // The run's ends are inset: line 2 sits between two red lines, line 3 starts a new run.
    expect(rule(2)).toContain('top 0px');
    expect(rule(3)).toContain('top 2px');
    expect(css).not.toContain(':host');
    expect(css).not.toContain('/*');
  });

  test('a host that passes none adds no sheet', async () => {
    const rerender = await view({});
    const shadow = host!.querySelector('diffs-container')!.shadowRoot!;
    const own = shadow.adoptedStyleSheets.length;
    await rerender({ lineDecorations: [{ lineStart: 1, lineEnd: 1, bar: 'red' }] });
    expect(shadow.adoptedStyleSheets.length).toBe(own + 1);
  });
});

describe.if(hasDom)('CodeFileView re-render', () => {
  test('a host re-rendering with new inline callbacks hands Pierre the same options', async () => {
    const rerender = await view({});
    const before = lastProps.options;
    await rerender({});
    for (const [key, value] of Object.entries(before ?? {})) expect(lastProps.options?.[key]).toBe(value);
  });
});
