import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CollapseAllKeepsPlace } from './CollapseAllKeepsPlace';
import { holdPagePlace, pagePlaceHeld } from './pagePlace';

const hasDom = typeof document !== 'undefined';
const VIEW = 900;

type CollapseAll = { collapsed: boolean; token: number };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

/**
 * A page 900 px tall that scrolls over three file shells. Each shell's place comes from the heights the last render
 * gave the shells (an attribute, so a look before the commit sees the old layout and one after it the new), and the
 * page never scrolls past its end, as a browser's does not.
 */
async function renderPage(heights: number[]) {
  const paths = ['a.ts', 'b.ts', 'c.ts'];
  const set: { state: (next: { heights: number[]; collapseAll?: CollapseAll }) => void } = { state: () => {} };
  function Page() {
    const [state, setState] = React.useState<{ heights: number[]; collapseAll?: CollapseAll }>({ heights });
    set.state = setState;
    const chapters = React.useRef<HTMLDivElement>(null);
    return (
      <div data-page="" style={{ overflowY: 'auto' }}>
        <div ref={chapters}>
          {paths.map((path, index) => <div key={path} data-guide-file-shell={path} data-height={state.heights[index]} />)}
        </div>
        <CollapseAllKeepsPlace collapseAll={state.collapseAll} rootRef={chapters} />
      </div>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Page />);
  });
  const page = host.querySelector<HTMLElement>('[data-page]')!;
  const shells = () => Array.from(page.querySelectorAll<HTMLElement>('[data-guide-file-shell]'));
  const total = () => shells().reduce((sum, shell) => sum + Number(shell.dataset.height), 0);
  let scrollTop = 0;
  const clamped = () => (scrollTop = Math.max(0, Math.min(scrollTop, total() - VIEW)));
  Object.defineProperty(page, 'scrollTop', { configurable: true, get: clamped, set: (top: number) => { scrollTop = top; } });
  page.getBoundingClientRect = () => new DOMRectReadOnly(0, 0, 1_000, VIEW);
  for (const shell of shells()) {
    shell.getBoundingClientRect = () => {
      let top = -clamped();
      for (const other of shells()) {
        if (other === shell) break;
        top += Number(other.dataset.height);
      }
      return new DOMRectReadOnly(0, top, 1_000, Number(shell.dataset.height));
    };
  }
  return {
    page,
    topOf: (path: string) => shells().find((shell) => shell.dataset.guideFileShell === path)!.getBoundingClientRect().top,
    collapseAll: (next: CollapseAll, nextHeights: number[]) => act(async () => set.state({ heights: nextHeights, collapseAll: next })),
  };
}

describe('Collapse all in a guide whose boxes fit their diff', () => {
  // Guards the review app's guided review (#4588): deep in a long file, Collapse all left the page clamped at the end
  // of a short page, and Expand all then landed at the top of a file in an earlier chapter.
  test.skipIf(!hasDom)('folding brings the file the reader was in into sight, and opening puts them back on the same row', async () => {
    const view = await renderPage([1_000, 30_000, 500]);
    view.page.scrollTop = 1_000 + 3_600;

    await view.collapseAll({ collapsed: true, token: 1 }, [50, 50, 50]);
    expect(view.topOf('b.ts')).toBeGreaterThanOrEqual(0);
    expect(view.topOf('b.ts')).toBeLessThan(VIEW);

    await view.collapseAll({ collapsed: false, token: 2 }, [1_000, 30_000, 500]);
    expect(view.page.scrollTop).toBe(4_600);
    expect(view.topOf('b.ts')).toBe(-3_600);
  });

  test.skipIf(!hasDom)('folding with room to scroll puts that file at the top of the view', async () => {
    const view = await renderPage([5_000, 30_000, 5_000]);
    view.page.scrollTop = 5_000 + 3_600;

    await view.collapseAll({ collapsed: true, token: 1 }, [5_000, 50, 5_000]);
    expect(view.topOf('b.ts')).toBe(0);
  });

  // Guards Collapse all from the keyboard while Whole file still holds the reader's line: that hold puts the page back
  // after every resize, so left on it would undo this move in the same frame.
  test.skipIf(!hasDom)('Whole file keeping the reader\'s line lets go before the move', async () => {
    const view = await renderPage([5_000, 30_000, 5_000]);
    view.page.scrollTop = 5_000 + 3_600;
    const ended: number[] = [];
    const release = holdPagePlace(view.page, () => {
      ended.push(view.page.scrollTop);
      release();
    });

    await view.collapseAll({ collapsed: true, token: 1 }, [5_000, 50, 5_000]);
    expect(pagePlaceHeld(view.page)).toBe(false);
    // Let go before the page was moved to the file.
    expect(ended).toEqual([5_000 + 3_600]);
    expect(view.topOf('b.ts')).toBe(0);
  });
});
