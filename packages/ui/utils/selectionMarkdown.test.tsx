/**
 * A selection of rendered Markdown copied as Markdown (DOM-gated, DOM_TESTS=1),
 * through the real block renderers. Failures to catch: a mark, link, list
 * marker, task box, quote, table or fence lost; whole blocks that are not the
 * source byte for byte; escaping added to plain words; a fence around code
 * selected inside a code block.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const rendered = hasDom ? await import('../components/RenderedMarkdown') : null;
const eager = hasDom ? await import('./selectionMarkdown') : null;
const lib = hasDom ? { ...eager!, ...(await import('./selectionMarkdownConvert')) } : null;

const DOC = [
  '# Release checklist',
  '',
  'Ship the **refund retry fix** today, with *care*, and run `bun test` first. See [the runbook](https://example.com/runbook).',
  '',
  '- First bullet item',
  '- Second bullet item',
  '',
  '1. Step one',
  '2. Step two',
  '',
  '- [ ] Open task',
  '- [x] Done task',
  '',
  '> Quoted line here.',
  '',
  '| Name | Owner |',
  '| --- | --- |',
  '| Retry | Ana |',
  '',
  '```ts',
  'const retries = 3;',
  '```',
].join('\n');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mount(markdown: string): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    const Rendered = rendered!.RenderedMarkdown;
    root.render(<Rendered markdown={markdown} />);
  });
  return host.firstElementChild as HTMLElement;
}

/** From the first letter of `from` to the last letter of the last `to`. */
function rangeOf(scope: Element, from: string, to = from): Range {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const all = nodes.map((n) => n.data).join('');
  const start = all.indexOf(from);
  const end = all.lastIndexOf(to) + to.length;
  if (start < 0 || end < to.length) throw new Error(`not found: ${from} .. ${to}`);
  const at = (i: number, isEnd: boolean): [Text, number] => {
    let sum = 0;
    for (const n of nodes) {
      if (isEnd ? i <= sum + n.data.length : i < sum + n.data.length) return [n, i - sum];
      sum += n.data.length;
    }
    throw new Error('past the end');
  };
  const range = document.createRange();
  range.setStart(...at(start, false));
  range.setEnd(...at(end, true));
  return range;
}

const lines = (from: number, to: number) => DOC.split('\n').slice(from - 1, to).join('\n');

test.skipIf(!hasDom)('each inline mark and a link come back with their syntax', async () => {
  const el = await mount(DOC);
  const md = (a: string, b?: string) => lib!.rangeToMarkdown(rangeOf(el, a, b));
  expect(md('refund retry fix')).toBe('**refund retry fix**');
  expect(md('care')).toBe('*care*');
  expect(md('bun test')).toBe('`bun test`');
  expect(md('the runbook')).toBe('[the runbook](https://example.com/runbook)');
  expect(md('Ship the', 'with care')).toBe('Ship the **refund retry fix** today, with *care*');
});

test.skipIf(!hasDom)('a cut inside bold keeps the bold', async () => {
  const el = await mount(DOC);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'retry fix'))).toBe('**retry fix**');
});

test.skipIf(!hasDom)('heading through lists, quote and table is the source; the whole document equals the source', async () => {
  const el = await mount(DOC);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Release checklist', 'Ana'))).toBe(lines(1, 18));
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Release checklist', 'const retries = 3;'))).toBe(DOC);
});

test.skipIf(!hasDom)('a plain paragraph copies its words exactly, with no escaping', async () => {
  const el = await mount('Keep a_b and 1. and #3 * as written here.\n');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'a_b', 'written'))).toBe('a_b and 1. and #3 * as written');
});

test.skipIf(!hasDom)('inside a code block: the code alone; past it: a fence with its language', async () => {
  const el = await mount(DOC);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'retries = 3'))).toBe('retries = 3');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Ana', 'const retries'))).toBe('Ana\n\n```ts\nconst retries\n```');
});

test.skipIf(!hasDom)('task lists keep their boxes; a cut item drops its marker only when cut at its start', async () => {
  const el = await mount(DOC);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Open task', 'Done task'))).toBe(lines(11, 12));
  expect(lib!.rangeToMarkdown(rangeOf(el, 'task', 'Done'))).toBe('task\n- [x] Done');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Step one', 'Step'))).toBe('1. Step one\n2. Step');
});

test.skipIf(!hasDom)('a nested list keeps its indentation', async () => {
  const nested = '- Parent item\n  - Child one\n  - Child two\n';
  const el = await mount(nested);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Parent item', 'Child two'))).toBe(nested.trimEnd());
  expect(lib!.rangeToMarkdown(rangeOf(el, 'item', 'Child two'))).toBe('item\n  - Child one\n  - Child two');
});

test.skipIf(!hasDom)('with no trustworthy source, blocks are converted from what is rendered', async () => {
  const el = await mount(DOC);
  lib!.setMarkdownSource(el, 'something else entirely');
  const md = lib!.rangeToMarkdown(rangeOf(el, 'Release checklist', 'const retries = 3;'))!;
  for (const part of ['# Release checklist', 'Ship the **refund retry fix** today', '[the runbook](https://example.com/runbook)',
    '- First bullet item\n- Second bullet item', '1. Step one\n2. Step two', '- [ ] Open task\n- [x] Done task',
    '> Quoted line here.', '| Name | Owner |\n| --- | --- |\n| Retry | Ana |', '```ts\nconst retries = 3;\n```']) {
    expect(md).toContain(part);
  }
});

test.skipIf(!hasDom)('copy writes Markdown beside the rendered HTML', async () => {
  const el = await mount(DOC);
  const copy = lib!.markdownCopy(rangeOf(el, 'Release checklist', 'Second bullet item'))!;
  expect(copy.text).toBe(lines(1, 6));
  expect(copy.html).toContain('<h1>');
});

test.skipIf(!hasDom)('before the converter loads, a key copy keeps the browser copy and the toolbar Copy waits for Markdown', async () => {
  const el = await mount(DOC);
  const range = rangeOf(el, 'refund retry fix');
  expect(eager!.markdownCopy(range)).toBeNull();
  const pending = eager!.markdownCopySourceFromRange(range, 'refund retry fix');
  expect(pending).toBeInstanceOf(Promise);
  expect((await pending)?.text).toBe('**refund retry fix**');
  expect(eager!.markdownCopy(range)?.text).toBe('**refund retry fix**');
});

test.skipIf(!hasDom)('a source that differs in any sliced block is not trusted', async () => {
  const el = await mount(DOC);
  lib!.setMarkdownSource(el, DOC.replace('- Second bullet item', '- Other words entirely'));
  const md = lib!.rangeToMarkdown(rangeOf(el, 'Release checklist', 'Ana'))!;
  expect(md).toContain('- Second bullet item');
  expect(md).not.toContain('Other words');
});

test.skipIf(!hasDom)('highlight marks leave no trace in the copy', async () => {
  const el = await mount(DOC);
  const strong = Array.from(el.querySelectorAll('strong')).find((s) => s.textContent === 'refund retry fix')!;
  const r = document.createRange();
  r.setStart(strong.firstChild!, 7);
  r.setEnd(strong.firstChild!, 12);
  const mark = document.createElement('mark');
  mark.className = 'annotation-highlight';
  r.surroundContents(mark);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Ship the', 'with care'))).toBe('Ship the **refund retry fix** today, with *care*');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'retry', 'today'))).toBe('**retry fix** today');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Release checklist', 'const retries = 3;'))).toBe(DOC);
});

const CONV = [
  '## Second level',
  '',
  '###### Sixth level',
  '',
  '1. Nested parent',
  '   - Child under ordered',
  '2. Next',
  '',
  'Between lists.',
  '',
  '3. Three',
  '4. Four',
  '',
  'Has ``a`b`` and ~~gone~~ and [wiki link](https://example.com/Foo_(bar)) and ![alt text](https://example.com/i.png) end.',
  '',
  '> - quoted item',
  '> - second quoted',
  '',
  '| A | B |',
  '| --- | --- |',
  '| `x\\|y` | p \\| q |',
  '',
  '````md',
  '```inner',
  '```',
  '````',
].join('\n');

test.skipIf(!hasDom)('conversion with no source: headings, nested and numbered lists, code spans, links, images, quotes, tables, fences', async () => {
  const el = await mount(CONV);
  expect(lib!.rangeToMarkdown(rangeOf(el, 'Second level', 'Four'))).toBe(CONV.split('\n').slice(0, 12).join('\n'));
  lib!.setMarkdownSource(el, 'unrelated');
  const md = lib!.rangeToMarkdown(rangeOf(el, 'Second level', '```'))!;
  for (const part of ['## Second level', '###### Sixth level', '1. Nested parent\n   - Child under ordered\n2. Next',
    '3. Three\n4. Four', 'Has ``a`b`` and ~~gone~~ and [wiki link](https://example.com/Foo_(bar)) and ![alt text](https://example.com/i.png) end.',
    '> - quoted item\n> - second quoted', '| A | B |\n| --- | --- |\n| `x\\|y` | p \\| q |', '````md\n```inner\n```\n````']) {
    expect(md).toContain(part);
  }
  expect(lib!.rangeToMarkdown(rangeOf(el, 'a`b'))).toBe('``a`b``');
  expect(lib!.rangeToMarkdown(rangeOf(el, 'wiki link'))).toBe('[wiki link](https://example.com/Foo_(bar))');
});
