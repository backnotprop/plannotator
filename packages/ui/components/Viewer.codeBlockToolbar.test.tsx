/** A code block's toolbar and comment box (DOM_TESTS=1): what the pointer or arriving colours must not take away. */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '../types';
import { __resetCodeHighlightCacheForTests, __setCodeHighlightModuleForTests } from '../utils/codeHighlight';

const hasDom = typeof document !== 'undefined';
// web-highlighter reads `window` when its module runs.
const Viewer = (hasDom ? (await import('./Viewer')).Viewer : null) as typeof import('./Viewer')['Viewer'];

const CODE = 'const archived = true;';
const blocks: Block[] = [{ id: 'code-1', type: 'code', content: CODE, language: 'typescript', order: 0, startLine: 1 }];

let root: Root | null = null;

async function mount(): Promise<void> {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(
    <Viewer blocks={blocks} markdown={`\`\`\`typescript\n${CODE}\n\`\`\``} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="selection" taterMode={false} disableCodePathValidation />,
  ));
}

const block = () => document.querySelector<HTMLElement>('[data-block-id="code-1"]')!;
const toolbar = () => document.querySelector<HTMLElement>('.annotation-toolbar');
const enter = (el: HTMLElement) => act(async () => { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })); });
const leave = (el: HTMLElement) => act(async () => { el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

afterEach(async () => {
  jest.useRealTimers();
  await act(async () => root?.unmount());
  root = null;
  if (hasDom) document.body.innerHTML = '';
  __resetCodeHighlightCacheForTests();
});

describe('a code block', () => {
  test.skipIf(!hasDom)('its toolbar stays when the pointer comes back while it is going away', async () => {
    await mount();
    jest.useFakeTimers();
    for (const left of [block, () => toolbar()!]) {
      await enter(block());
      expect(toolbar()).not.toBeNull();
      await leave(left());
      await wait(150);
      await enter(block());
      await wait(300);
      expect(toolbar()).not.toBeNull();
    }
    await leave(block());
    await wait(300);
    expect(toolbar()).toBeNull();
  });

  test.skipIf(!hasDom)('an open comment keeps its words when the colours arrive', async () => {
    let colour = () => {};
    __setCodeHighlightModuleForTests({
      getSharedHighlighter: () => new Promise((resolve) => { const before = colour; colour = () => { before(); resolve(undefined); }; }),
      getHighlighterIfLoaded: () => ({
        codeToTokens: (code: string) => ({ tokens: code.split('\n').map((content) => [{ content, color: '#79c0ff' }]) }),
      }),
    } as unknown as typeof import('@pierre/diffs'));
    await mount();
    await enter(block());
    const field = () => document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea, textarea');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', bubbles: true, cancelable: true })); });
    for (let i = 0; i < 100 && field()?.value !== 'H'; i++) await act(async () => new Promise((r) => setTimeout(r, 20)));
    const typedIn = field()!;
    expect(typedIn.value).toBe('H');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(typedIn, 'Hold this');
      typedIn.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(block().querySelector('code span[style]')).toBeNull();
    const coloured = () => block().querySelector('code span[style]') !== null;
    for (let i = 0; i < 100 && !coloured(); i++) await act(async () => { colour(); await new Promise((r) => setTimeout(r, 20)); });
    expect(coloured()).toBe(true);
    expect(field()).toBe(typedIn);
    expect(typedIn.value).toBe('Hold this');
    expect(document.activeElement === typedIn).toBe(true);
  });
});
