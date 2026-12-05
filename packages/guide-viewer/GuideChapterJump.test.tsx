import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeGuideData } from '@plannotator/core/guide';
import type { DiffFile } from './types';
import { GuideHostProvider, type GuideChapterRevealTarget, type GuideHostValue, type GuideRevealTarget } from './host';
import { GuideView } from './GuideView';

// A jump to a chapter (a `chapter:` link, J / K, the host's chapters menu) unfolds it, with files or none; a chapter
// folded by hand or by its Reviewed tick stays folded until the reader jumps to it.

const hasDom = typeof document !== 'undefined';

function FakeDiffRenderer(props: Record<string, unknown>) {
  const files = props.files as DiffFile[];
  return <div data-file={files[0]?.path} />;
}

function makeFile(path: string): DiffFile {
  return {
    path,
    patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`,
    additions: 1,
    deletions: 1,
    status: 'modified',
  };
}

// Chapters 2 and 3 are reviewed, so they start folded. Chapter 3 shows no file (its file is not in the change).
const guide: CodeGuideData = {
  title: 'Guide',
  intent: 'Intent.',
  sections: [
    { title: 'First', overview: 'Go to [the second](chapter:2) or [the third](chapter:3).', diffs: [{ file: 'a.ts' }] },
    { title: 'Second', overview: 'Words.', diffs: [{ file: 'b.ts' }] },
    { title: 'Third', overview: 'Only words.', diffs: [{ file: 'gone.ts' }] },
  ],
  reviewed: [false, true, true],
};
const files = [makeFile('a.ts'), makeFile('b.ts')];
const allFiles: CodeGuideData = {
  title: 'Guide',
  intent: 'Intent.',
  sections: [{ title: 'All files', overview: '', diffs: [{ file: 'a.ts' }, { file: 'b.ts' }] }],
  reviewed: [false],
};

let root: Root | null = null;
let container: HTMLElement | null = null;
let restoreScroll: (() => void) | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  restoreScroll?.();
  restoreScroll = null;
});

type Harness = {
  revealed: string[];
  scrolled: string[];
  step: (direction: 1 | -1) => Promise<void>;
  menu: (index: number) => Promise<void>;
  redraw: () => Promise<void>;
};

async function render(): Promise<Harness> {
  const revealed: string[] = [];
  const scrolled: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
    const section = this.getAttribute('data-guide-section');
    if (section !== null) scrolled.push(section);
  };
  restoreScroll = () => {
    HTMLElement.prototype.scrollIntoView = original;
  };
  const stepRef: React.MutableRefObject<((step: 1 | -1) => void) | null> = { current: null };
  let openFromMenu: ((index: number) => void) | null = null;
  let showOther: ((other: boolean) => void) | null = null;

  // The review app's host: it owns the file reveal channel and, like the Inbox, a chapters menu of its own.
  const App = () => {
    const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
    const [revealFile, setRevealFile] = React.useState<GuideRevealTarget | null>(null);
    const [revealChapter, setRevealChapter] = React.useState<GuideChapterRevealTarget | null>(null);
    openFromMenu = (index) => setRevealChapter((was) => ({ index, token: (was?.token ?? 0) + 1 }));
    // The Inbox's All files mode hands GuideView another guide; back in Walkthrough the chapter cards mount again.
    const [other, setOther] = React.useState(false);
    showOther = setOther;
    const shown = other ? allFiles : guide;
    const value: GuideHostValue<Record<string, unknown>> = {
      files,
      DiffRenderer: FakeDiffRenderer as unknown as GuideHostValue<Record<string, unknown>>['DiffRenderer'],
      getDiffRendererProps: () => ({}),
      revealFile,
      revealChapter,
      onRevealFile: (path) => {
        revealed.push(path);
        setRevealFile((was) => ({ path, token: (was?.token ?? 0) + 1 }));
      },
    };
    return (
      <GuideHostProvider value={value}>
        <GuideView
          guide={shown}
          reviewed={shown.reviewed}
          onToggleReviewed={() => {}}
          focusedFile={focusedFile}
          onFocusFile={setFocusedFile}
          chapterStepRef={stepRef}
        />
      </GuideHostProvider>
    );
  };

  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(<App />);
  });
  return {
    revealed,
    scrolled,
    step: async (direction) => {
      await act(async () => stepRef.current!(direction));
    },
    menu: async (index) => {
      await act(async () => openFromMenu!(index));
    },
    redraw: async () => {
      await act(async () => showOther!(true));
      await act(async () => showOther!(false));
    },
  };
}

const card = (index: number) => container!.querySelector(`[data-guide-section="${index}"]`);
const isOpen = (index: number) => !!card(index)?.querySelector('[data-guide-section-grid]');
const link = (label: string) =>
  [...container!.querySelectorAll<HTMLElement>('[data-guide-link]')].find((el) => el.textContent === label)!;
const foldByHand = async (index: number) => {
  await act(async () => card(index)!.querySelector<HTMLElement>('[aria-label="Collapse section"]')!.click());
};

describe('a jump to a chapter unfolds it', () => {
  test.skipIf(!hasDom)('a reviewed chapter starts folded and stays folded with no jump', async () => {
    await render();
    expect([isOpen(0), isOpen(1), isOpen(2)]).toEqual([true, false, false]);
  });

  test.skipIf(!hasDom)('a chapter link unfolds a folded chapter with files and reveals its first file', async () => {
    const view = await render();
    await act(async () => link('the second').click());
    expect(isOpen(1)).toBe(true);
    expect(view.revealed).toEqual(['b.ts']);
  });

  test.skipIf(!hasDom)('a chapter link unfolds a folded chapter with no file and scrolls to it', async () => {
    const view = await render();
    await act(async () => link('the third').click());
    expect(isOpen(2)).toBe(true);
    expect(view.scrolled).toEqual(['2']);
  });

  test.skipIf(!hasDom)('J / K unfold folded chapters, with files and without', async () => {
    const view = await render();
    await view.step(1);
    expect(isOpen(1)).toBe(true);
    expect(view.revealed).toEqual(['b.ts']);
    await view.step(1);
    expect(isOpen(2)).toBe(true);
    expect(view.scrolled).toEqual(['2']);
  });

  test.skipIf(!hasDom)("the host's chapters menu unfolds a folded chapter, with files and without", async () => {
    const view = await render();
    await view.menu(1);
    expect(isOpen(1)).toBe(true);
    await view.menu(2);
    expect(isOpen(2)).toBe(true);
    // The host scrolls for its own menu (and reveals a file if it wants); the guide only unfolds the chapter.
    expect(view.revealed).toEqual([]);
  });

  test.skipIf(!hasDom)('a chapter folded by hand stays folded until the reader jumps to it again', async () => {
    const view = await render();
    await act(async () => link('the third').click());
    expect(isOpen(2)).toBe(true);
    await foldByHand(2);
    expect(isOpen(2)).toBe(false);
    // Other jumps leave it folded.
    await act(async () => link('the second').click());
    await view.menu(0);
    expect(isOpen(2)).toBe(false);
    // A jump to it unfolds it again, the same chapter jumped to twice included.
    await view.menu(2);
    expect(isOpen(2)).toBe(true);
    await foldByHand(2);
    await view.menu(2);
    expect(isOpen(2)).toBe(true);
  });

  test.skipIf(!hasDom)('a jump made before the cards are drawn again does not unfold the chapter again', async () => {
    const view = await render();
    await act(async () => link('the third').click());
    await foldByHand(2);
    await view.menu(1);
    await foldByHand(1);
    await view.redraw();
    expect([isOpen(0), isOpen(1), isOpen(2)]).toEqual([true, false, false]);
  });

  test.skipIf(!hasDom)('after the cards are drawn again, a jump opens only the chapter jumped to', async () => {
    const view = await render();
    await act(async () => link('the third').click());
    await foldByHand(2);
    await view.redraw();
    await view.step(1);
    expect([isOpen(1), isOpen(2)]).toEqual([true, false]);
    await view.menu(2);
    expect(isOpen(2)).toBe(true);
  });
});
