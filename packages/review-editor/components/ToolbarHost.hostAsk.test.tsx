import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiffSelection, DiffSelectionActions } from '../utils/diffSelectionActions';
import type { ToolbarHostHandle } from './ToolbarHost';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ToolbarHost } = (hasDom ? await import('./ToolbarHost') : {}) as typeof import('./ToolbarHost');

const PATCH = ['--- a/src/worker.ts', '+++ b/src/worker.ts', '@@ -14,3 +14,5 @@', ' a', '+b', '+c', '+d', ' e', ''].join('\n');
const originalMatchMedia = hasDom ? window.matchMedia : undefined;

let root: Root | null = null;
let ref = createRef<ToolbarHostHandle>();

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  if (hasDom) {
    document.body.innerHTML = '';
    window.matchMedia = originalMatchMedia!;
  }
});

function draw(actions?: DiffSelectionActions) {
  if (!root) {
    ref = createRef<ToolbarHostHandle>();
    root = createRoot(document.body.appendChild(document.createElement('div')));
  }
  act(() =>
    root!.render(
      <ToolbarHost ref={ref} patch={PATCH} filePath="src/worker.ts" isFocused onLineSelection={() => {}} onAddAnnotation={() => {}} onEditAnnotation={() => {}} selectionActions={actions} />,
    ),
  );
}
const select = (start: number, end: number, side: 'additions' | 'deletions' = 'additions') => act(() => ref.current!.handleLineSelectionEnd({ start, end, side }));
const field = () => document.querySelector<HTMLTextAreaElement>('[data-highlight-composer] textarea');
const ask = () => document.querySelector<HTMLButtonElement>('[data-host-ask]');
const type = (words: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe.skipIf(!hasDom)("a host's Ask in the comment box", () => {
  test('a selection opens the box ready to type, whether or not Ask is offered, and Ask coming or going keeps the words', () => {
    draw();
    select(16, 18);
    expectFocusOn(field());
    expect(ask()).toBeNull();
    type('Why three?');
    draw({ onAsk: () => {} });
    expect(ask()).not.toBeNull();
    expect(field()!.value).toBe('Why three?');
    draw();
    expect(field()!.value).toBe('Why three?');
  });

  test('Ask takes the lines and the words, closes the box, and leaves no copy of the words as a comment', () => {
    const asked: [DiffSelection, string][] = [];
    draw({ onAsk: (selection, words) => asked.push([selection, words]) });
    select(18, 16);
    type('  Why three?  ');
    act(() => ask()!.click());
    expect(asked).toEqual([[{ filePath: 'src/worker.ts', lineStart: 16, lineEnd: 18, side: 'new' }, 'Why three?']]);
    expect(field()).toBeNull();
    select(16, 18);
    expect(field()!.value).toBe('');
  });

  test('a touch screen gets the full-screen composer at once, with an Ask that needs no words', () => {
    window.matchMedia = ((query: string) => ({ matches: query === '(pointer: coarse)', media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })) as typeof window.matchMedia;
    const asked: [DiffSelection, string][] = [];
    draw({ onAsk: (selection, words) => asked.push([selection, words]) });
    select(14, 14, 'deletions');
    expect(document.querySelector('[role="dialog"] [data-host-ask]')).not.toBeNull();
    act(() => ask()!.click());
    expect(asked).toEqual([[{ filePath: 'src/worker.ts', lineStart: 14, lineEnd: 14, side: 'old' }, '']]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
