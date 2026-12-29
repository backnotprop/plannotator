/**
 * A part of a line drawn again beside words that are, or were, highlighted. React puts the new part before the text
 * node it drew after it: a highlight that took that node out of the page made React throw, and the whole view went.
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const HOOKS = hasDom
  ? {
      useAnnotationHighlighter: (await import('./useAnnotationHighlighter')).useAnnotationHighlighter,
      useAnnotationHighlighterTouchOffer: (await import('./useAnnotationHighlighterTouchOffer')).useAnnotationHighlighterTouchOffer,
    }
  : null;
type HookName = 'useAnnotationHighlighter' | 'useAnnotationHighlighterTouchOffer';

const HEAD = 'It waits on ';
const TAIL = ' and ships once that one is done.';
const WHOLE = `${HEAD}the release${TAIL}`;

interface Handle {
  highlightRange(range: Range, mode?: 'comment' | 'redline'): void;
  removeHighlight(id: string): void;
}

const Bare = () => <a href="#a">the release</a>;
const Armed = () => <a href="#a">the release</a>;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function draw(name: HookName) {
  const useHook = HOOKS![name];
  const handle: { current: Handle | null } = { current: null };
  function Line({ armed, tail }: { armed: boolean; tail: string }) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    handle.current = useHook({ containerRef, annotations: [], selectedAnnotationId: null, mode: 'selection', onAddAnnotation: () => {} }) as unknown as Handle;
    return (
      <div ref={containerRef}>
        <p data-block-id="block-1">
          {HEAD}
          {armed ? <Armed /> : <Bare />}
          {tail}
        </p>
      </div>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (armed: boolean, tail = TAIL) => act(async () => root!.render(<Line armed={armed} tail={tail} />));
  await render(false);
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  const line = host.querySelector('p')!;
  const textAt = (needle: string): [Text, number] => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(needle);
      if (at >= 0) return [node as Text, at];
    }
    throw new Error(`no text "${needle}"`);
  };
  return {
    line,
    render,
    /** `redline` is saved at once; a comment is a draft until it is sent, and goes when another begins. */
    async mark(from: string, to = from, mode: 'comment' | 'redline' = 'comment'): Promise<string> {
      const before = new Set([...line.querySelectorAll<HTMLElement>('mark')].map((m) => m.dataset.highlightId));
      const range = document.createRange();
      range.setStart(...textAt(from));
      const [end, at] = textAt(to);
      range.setEnd(end, at + to.length);
      await act(async () => handle.current!.highlightRange(range, mode));
      return [...line.querySelectorAll<HTMLElement>('mark')].map((m) => m.dataset.highlightId!).find((id) => !before.has(id))!;
    },
    unmark: (id: string) => act(async () => handle.current!.removeHighlight(id)),
    marked: () => [...line.querySelectorAll('mark')].map((m) => m.textContent).join(''),
  };
}

for (const name of ['useAnnotationHighlighter', 'useAnnotationHighlighterTouchOffer'] as const) {
  describe(name, () => {
    for (const [what, from, to] of [
      ['up to a word after it', 'waits', 'ships'],
      ['to the end of the line', 'waits', 'done.'],
      ['only after it', ' and ships', 'done.'],
    ] as const) {
      test.skipIf(!hasDom)(`a link drawn again beside a highlight ${what} keeps the line, and the highlight on the words`, async () => {
        const { line, render, mark, marked } = await draw(name);
        await mark(from, to);
        const words = WHOLE.slice(WHOLE.indexOf(from), WHOLE.indexOf(to) + to.length);
        expect(marked()).toBe(words);
        await render(true);
        expect(line.textContent).toBe(WHOLE);
        // The link is new: its own words lost the highlight, those around it did not.
        expect(marked()).toBe(words.replace('the release', ''));
        await render(false);
        expect(line.textContent).toBe(WHOLE);
      });

      test.skipIf(!hasDom)(`a link drawn again beside words whose highlight ${what} was taken off keeps the line, and the words can change`, async () => {
        const { line, render, mark, unmark } = await draw(name);
        await unmark(await mark(from, to));
        await unmark(await mark(from, to));
        expect(line.querySelector('mark')).toBeNull();
        await render(true);
        expect(line.textContent).toBe(WHOLE);
        await render(true, ' and is out.');
        expect(line.textContent).toBe(`${HEAD}the release and is out.`);
      });
    }

    test.skipIf(!hasDom)('one of two saved highlights on the same words taken off leaves the other, and a link drawn again keeps the line', async () => {
      const { line, render, mark, unmark, marked } = await draw(name);
      const first = await mark('ships once that', 'ships once that', 'redline');
      const second = await mark(' and ', 'one is', 'redline');
      expect(marked()).toBe(' and ships once that one is');
      await unmark(second);
      expect(marked()).toBe('ships once that');
      await render(true);
      expect(line.textContent).toBe(WHOLE);
      await unmark(first);
      expect(marked()).toBe('');
      await render(false, ' and is out.');
      expect(line.textContent).toBe(`${HEAD}the release and is out.`);
    });
  });
}
