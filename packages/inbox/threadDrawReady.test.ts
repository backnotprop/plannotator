/**
 * A thread read waits for its math before it draws, never for its code (#2593):
 * the grammars and KaTeX are chunks the Inbox serves on first use. What
 * regresses: math painting as TeX, then typeset; a thread held up for its
 * code's colours, or for nothing; a grammar loaded for a diagram fence.
 *
 * `@pierre/diffs` and the KaTeX loader are stood in for through ui's seams, so
 * a test holds a grammar or KaTeX "in flight" and sees whether the read waits.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { __resetCodeHighlightCacheForTests, __setCodeHighlightModuleForTests, highlightToHtml } from '@plannotator/ui/utils/codeHighlight';
import { getMathRenderer, resetMathRenderer, setMathRendererLoader, type MathRenderer } from '@plannotator/ui/utils/math';
import { __setDrawReadyCapForTests, setThreadFenceTheme, threadDrawReady } from './threadDrawReady';

const THEME = 'pierre-light';
const TS = "export const x: number = 1;";

function thread(...bodies: string[]): InboxThread {
  const messages = bodies.map((body, i) => ({ id: `msg_${i}`, body }) as InboxMessageWire);
  return { thread_id: 'msg_0', messages } as InboxThread;
}

/** Stand-in for `@pierre/diffs`: each attach waits until `release()`; `asked` is every grammar asked for. */
function heldPierre() {
  const held: Array<() => void> = [];
  const asked: string[] = [];
  const mod = {
    getSharedHighlighter: ({ langs }: { langs: string[] }) => {
      asked.push(...langs);
      return new Promise((resolve) => held.push(() => resolve(undefined)));
    },
    getHighlighterIfLoaded: () => ({
      codeToTokens: (code: string) => ({ tokens: code.split('\n').map((line) => [{ content: line, color: '#d73a49' }]) }),
    }),
  };
  __setCodeHighlightModuleForTests(mod as unknown as typeof import('@pierre/diffs'));
  return { asked, release: () => held.splice(0).forEach((resolve) => resolve()) };
}

/** Whether `promise` has settled after the queue drains (a real chunk takes a task at least). */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => (done = true));
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  return done;
}

beforeEach(() => {
  setThreadFenceTheme(THEME);
  resetMathRenderer();
});

afterEach(() => {
  __setCodeHighlightModuleForTests(undefined);
  __resetCodeHighlightCacheForTests();
  setMathRendererLoader(null);
  resetMathRenderer();
});

test('a thread with code draws at once, its grammars asked for in the window theme', async () => {
  const pierre = heldPierre();
  const ready = threadDrawReady(
    thread('```ts\n' + TS + '\n```\n\nand\n\n```rust\nfn main() {}\n```', ':::question\nWhich one?\n\n```python\nprint(1)\n```\n:::', '```mermaid\ngraph TD; A-->B\n```'),
  );
  expect(await settled(ready)).toBe(true);
  // A diagram fence asks for none.
  expect(pierre.asked.sort()).toEqual(['python', 'rust', 'ts']);
});

test('a thread with no code and no math is not held up, and loads nothing', async () => {
  const pierre = heldPierre();
  let loads = 0;
  setMathRendererLoader(() => {
    loads++;
    return new Promise<MathRenderer>(() => {});
  });
  const ready = threadDrawReady(thread('Plain words.', 'A `const x` inline and a [link](https://example.com).'));
  expect(await settled(ready)).toBe(true);
  expect(pierre.asked).toEqual([]);
  expect(loads).toBe(0);
});

test('a thread with math draws once KaTeX is in, so the math paints typeset, never as TeX', async () => {
  heldPierre();
  let land: (r: MathRenderer) => void = () => {};
  setMathRendererLoader(() => new Promise<MathRenderer>((resolve) => (land = resolve)));
  const ready = threadDrawReady(thread('The delay is $d_0 \\cdot 2^n$ at most.'));
  expect(await settled(ready)).toBe(false);
  expect(getMathRenderer()).toBeNull();
  land({ renderToString: (tex) => `<span class="katex">${tex}</span>` });
  expect(await settled(ready)).toBe(true);
  expect(getMathRenderer()).not.toBeNull();
});

test('a grammar whose chunk failed is asked for again on the next read', async () => {
  const asked: string[] = [];
  let up = false;
  __setCodeHighlightModuleForTests({
    // The Inbox was away for the first fetch, back for the second.
    getSharedHighlighter: ({ langs }: { langs: string[] }) => {
      asked.push(...langs);
      return up ? Promise.resolve(undefined) : Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
    },
    getHighlighterIfLoaded: () => ({
      codeToTokens: (code: string) => ({ tokens: code.split('\n').map((line) => [{ content: line, color: '#d73a49' }]) }),
    }),
  } as unknown as typeof import('@pierre/diffs'));
  await threadDrawReady(thread('```go\nfunc main() {}\n```'));
  await settled(Promise.resolve());
  expect(highlightToHtml('func main() {}', 'go', THEME)).toBeNull();
  up = true;
  await threadDrawReady(thread('```go\nfunc main() {}\n```'));
  await settled(Promise.resolve());
  expect(asked).toEqual(['go', 'go']);
  expect(highlightToHtml('func main() {}', 'go', THEME)).toContain('<span style="color:#d73a49">');
});

test('a KaTeX chunk that stalled past the cap holds one read only: the next draws at once', async () => {
  __setDrawReadyCapForTests(40);
  try {
    let land: (r: MathRenderer) => void = () => {};
    const load = new Promise<MathRenderer>((resolve) => (land = resolve));
    setMathRendererLoader(() => load);
    const started = Date.now();
    await threadDrawReady(thread('The delay is $d_0$ at most.'));
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(await settled(threadDrawReady(thread('And $x_1$ too.')))).toBe(true);
    land({ renderToString: (tex) => tex });
    expect(await settled(Promise.resolve())).toBe(true);
    expect(getMathRenderer()).not.toBeNull();
  } finally {
    __setDrawReadyCapForTests(undefined);
  }
});
