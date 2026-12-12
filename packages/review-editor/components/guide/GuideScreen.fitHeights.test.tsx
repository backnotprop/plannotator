import { afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The diff worker is a Vite `?worker&inline` import Bun cannot load; the sibling guide tests stub the pool the same way.
mock.module('../../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));
import { ReviewStateProvider, type ReviewState } from '../../dock/ReviewStateContext';
import { DEMO_GUIDE_ID } from '../../demoGuide';

// Guards #2643: code review's guided review drew every chapter's diff in a box of at most 620 px with its own scroller,
// so a long file was read through a slot a third of a tall screen and the wheel scrolled the box, not the page. The
// review app now fits each box to its diff as the Inbox's guided review does (GuideView `fitFileHeights`).

const hasDom = typeof document !== 'undefined';
// GuideScreen's prose comments pull in web-highlighter, which reads `window` at module-eval time.
const { GuideScreen } = (hasDom ? await import('./GuideScreen') : {}) as typeof import('./GuideScreen');
let root: Root | null = null;
let host: HTMLElement | null = null;
const originalFetch = globalThis.fetch;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
});

/** A new file of `lines` added lines, as the review's patch carries it. */
function addedFile(path: string, lines: number) {
  const body = Array.from({ length: lines }, (_, i) => `+export const row${i} = ${i};`).join('\n');
  return {
    path,
    oldPath: path,
    status: 'added',
    patch: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines} @@\n${body}\n`,
    additions: lines,
    deletions: 0,
  };
}

async function renderGuide(files: ReturnType<typeof addedFile>[]) {
  globalThis.fetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
  const state = {
    diffStyle: 'unified',
    files,
    viewedFiles: new Set<string>(),
    allAnnotations: [],
    selectedAnnotationId: null,
    prMetadata: null,
    currentWorktreePath: null,
    generatedFiles: new Set<string>(),
  } as unknown as ReviewState;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <ReviewStateProvider value={state}>
        <GuideScreen
          activeGuideJobId={DEMO_GUIDE_ID}
          jobs={[]}
          capabilities={null}
          launchJob={async () => null}
          killJob={async () => {}}
          onClose={() => {}}
          viewedReady
        />
      </ReviewStateProvider>,
    ),
  );
}

const box = (path: string) => host!.querySelector<HTMLElement>(`[data-guide-file-shell="${path}"] [data-guide-code-view-mounted]`)!;
/** The box's height as laid out: a fitted box holds a minimum and grows with its content. */
const boxHeight = (path: string) => box(path).style.minHeight || box(path).style.height;

describe('Guided review in code review: diff heights', () => {
  test.skipIf(!hasDom)("a chapter's diff is as tall as its rows, with no scroller of its own", async () => {
    await renderGuide([addedFile('src/components/Button.tsx', 100), addedFile('src/hooks/useAuth.ts', 3)]);
    // 100 rows of 20 px, the 32 px file header, the box's 8 px padding above and below and its 1 px border: far past
    // the old 620 px.
    expect(boxHeight('src/components/Button.tsx')).toBe('2050px');
    // A short file is not padded out to a 150 px floor either: 3 rows, header, padding, border.
    expect(boxHeight('src/hooks/useAuth.ts')).toBe('110px');
    // The page scrolls, not the box: nothing inside the file's box is a vertical scroller.
    const button = box('src/components/Button.tsx');
    expect(button.getAttribute('data-guide-code-view-mounted')).toBe('true');
    expect(button.className).not.toContain('overflow-hidden');
    expect(button.querySelector('[class*="overflow-y-auto"]')).toBeNull();
    // GuideFileCard holds the reader's place when a box above the view changes height; the browser's own scroll
    // anchoring would move the page a second time, so the guide opts out of it.
    expect(host!.firstElementChild!.className).toContain('[overflow-anchor:none]');
  });

  test.skipIf(!hasDom)('a 3,000-line diff holds its whole height from the start, so nothing below it jumps as it draws', async () => {
    await renderGuide([addedFile('src/components/Button.tsx', 2), addedFile('src/services/api.ts', 3000)]);
    // The estimate from the hunk's rows is the box's height before the renderer has measured anything.
    expect(boxHeight('src/services/api.ts')).toBe(`${18 + 32 + 3000 * 20}px`);
    // And it is still one box in the page's flow: no scroller inside it to trap the wheel over 60,000 px of rows.
    expect(box('src/services/api.ts').querySelector('[class*="overflow-y-auto"]')).toBeNull();
  });
});
