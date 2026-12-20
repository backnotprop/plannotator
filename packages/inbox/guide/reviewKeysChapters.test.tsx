/**
 * J and K in a guided review in the Inbox (guide/ReviewKeys.tsx) reach a folded chapter. A folded chapter draws no
 * file, so the files J steps through end at the last open one: past it J unfolds the next folded chapter (through
 * the reader's chapter jump, ReviewPane's `revealChapter`) and lands on its first file; K before the first open file
 * unfolds the previous one and lands on its last file. What would regress: J stopping at the last open file with a
 * folded chapter after it (no keyboard way into it), a chapter with no file unfolded for nothing, or a review with no
 * chapter jump (a PR's page) doing anything new.
 *
 * The real reader (GuideView, its chapter cards and file shells) with a stand-in diff; happy-dom lays nothing out, so
 * every file reads as the one at the top: J starts from the file the last step landed on, else the last open file
 * (reviewKeys.test.tsx stubs the layout, the end of the scroll included). DOM-gated: runs under
 * DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeGuideData } from '@plannotator/core/guide';
import type { DiffFile } from '@plannotator/guide-viewer/types';
import type { GuideChapterRevealTarget, GuideHostValue, GuideRevealTarget } from '@plannotator/guide-viewer/host';

const hasDom = typeof document !== 'undefined';
// review-editor (under ReviewKeys) reads `window` as it loads: only under happy-dom.
const { ReviewKeys } = (hasDom ? await import('./ReviewKeys') : {}) as typeof import('./ReviewKeys');
const { GuideView } = (hasDom ? await import('@plannotator/guide-viewer/GuideView') : {}) as typeof import('@plannotator/guide-viewer/GuideView');
const { GuideHostProvider } = (hasDom ? await import('@plannotator/guide-viewer/host') : {}) as typeof import('@plannotator/guide-viewer/host');

const patch = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
const file = (path: string): DiffFile => ({ path, patch: patch(path), additions: 1, deletions: 1, status: 'modified' });
const FILES = ['src/harbor.ts', 'src/dock.ts', 'src/quay.ts', 'src/pier.ts'].map(file);
const DIFF = FILES.map((f) => f.patch).join('');

function StandInDiff(props: Record<string, unknown>) {
  return <div data-file={(props.files as DiffFile[])[0]?.path} />;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let reached: string[] = [];
const realScroll = hasDom ? HTMLElement.prototype.scrollIntoView : undefined;

beforeEach(() => {
  if (!hasDom) return;
  reached = [];
  HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
    const path = this.getAttribute('data-guide-file-shell');
    if (path !== null) reached.push(path);
  };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  HTMLElement.prototype.scrollIntoView = realScroll!;
});

/** A guided review whose chapters folded as `reviewed` says (a Reviewed tick folds its chapter), with J and K on it. */
async function open(guide: CodeGuideData, { chapterJump = true } = {}) {
  const App = () => {
    const [revealFile, setRevealFile] = React.useState<GuideRevealTarget | null>(null);
    const [revealChapter, setRevealChapter] = React.useState<GuideChapterRevealTarget | null>(null);
    const [focused, setFocused] = React.useState<string | null>(null);
    const value: GuideHostValue<Record<string, unknown>> = {
      files: FILES,
      DiffRenderer: StandInDiff as unknown as GuideHostValue<Record<string, unknown>>['DiffRenderer'],
      getDiffRendererProps: () => ({}),
      revealFile,
      revealChapter,
      onRevealFile: (path) => setRevealFile((was) => ({ path, token: (was?.token ?? 0) + 1 })),
    };
    // As ReviewPane wires it: the keys' chapter jump is the reader's.
    const openChapter = (index: number) => setRevealChapter((was) => ({ index, token: (was?.token ?? 0) + 1 }));
    return (
      <section data-review-message="">
        <GuideHostProvider value={value}>
          <GuideView guide={guide} reviewed={guide.reviewed} onToggleReviewed={() => {}} focusedFile={focused} onFocusFile={setFocused} />
        </GuideHostProvider>
        <ReviewKeys diff={DIFF} viewed={false} {...(chapterJump ? { onOpenChapter: openChapter } : {})} />
      </section>
    );
  };
  host = document.createElement('div');
  document.body.append(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<App />);
  });
}

const press = async (key: string) => {
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, composed: true }));
  });
  // The chapter unfolds over a few renders; the step lands once its files are drawn.
  await act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
};
const shells = () => [...host!.querySelectorAll<HTMLElement>('[data-guide-file-shell]')].map((el) => el.dataset.guideFileShell);

const guide = (reviewed: boolean[], sections: CodeGuideData['sections']): CodeGuideData => ({ title: 'Harbor', intent: 'Ship it.', sections, reviewed });
const CHAPTERS: CodeGuideData['sections'] = [
  { title: 'Harbor', overview: 'Words.', diffs: [{ file: 'src/harbor.ts' }] },
  { title: 'Dock and quay', overview: 'Words.', diffs: [{ file: 'src/dock.ts' }, { file: 'src/quay.ts' }] },
  { title: 'Gone', overview: 'Only words.', diffs: [{ file: 'src/gone.ts' }] },
  { title: 'Pier', overview: 'Words.', diffs: [{ file: 'src/pier.ts' }] },
];

test.skipIf(!hasDom)('J past the last open file unfolds the next folded chapter and lands on its first file; a chapter with no file is passed over', async () => {
  await open(guide([false, true, true, true], CHAPTERS));
  expect(shells()).toEqual(['src/harbor.ts']);
  await press('j');
  expect(shells()).toEqual(['src/harbor.ts', 'src/dock.ts', 'src/quay.ts']);
  expect(reached).toEqual(['src/dock.ts']);
  // On from the file J landed on (every file reads as at the top here, so the scroll alone would say the last one).
  await press('j');
  expect(reached).toEqual(['src/dock.ts', 'src/quay.ts']);
  // From the chapter's last file J goes on: "Gone" shows no file, so Pier.
  await press('j');
  expect(shells()).toEqual(['src/harbor.ts', 'src/dock.ts', 'src/quay.ts', 'src/pier.ts']);
  expect(reached).toEqual(['src/dock.ts', 'src/quay.ts', 'src/pier.ts']);
  // Nothing folded after it: J stays.
  await press('j');
  expect(reached).toEqual(['src/dock.ts', 'src/quay.ts', 'src/pier.ts']);
  expect(host!.querySelector('[data-guide-section="2"][data-guide-section-folded]')).not.toBeNull();
});

test.skipIf(!hasDom)('K before the first open file unfolds the previous folded chapter and lands on its last file', async () => {
  await open(guide([true, true, false, false], CHAPTERS));
  expect(shells()).toEqual(['src/pier.ts']);
  await press('k');
  expect(shells()).toEqual(['src/dock.ts', 'src/quay.ts', 'src/pier.ts']);
  expect(reached).toEqual(['src/quay.ts']);
});

test.skipIf(!hasDom)('a review with no chapter jump (a PR’s page) keeps J at the last open file', async () => {
  await open(guide([false, true, true, true], CHAPTERS), { chapterJump: false });
  await press('j');
  expect(shells()).toEqual(['src/harbor.ts']);
  expect(reached).toEqual([]);
});

const HANDS: [string, () => Event][] = [
  ['a wheel', () => new WheelEvent('wheel', { deltaY: -120, bubbles: true })],
  ['a touch', () => new Event('touchmove', { bubbles: true })],
  ['a press on the scroll', () => new PointerEvent('pointerdown', { bubbles: true })],
  ['a key', () => new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })],
];
for (const [what, hand] of HANDS) {
  test.skipIf(!hasDom)(`${what} of the person right after J, before the chapter draws, ends the landing: it unfolds, the view stays theirs`, async () => {
    await open(guide([false, true, true, true], CHAPTERS));
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, cancelable: true, composed: true }));
      host!.querySelector('[data-guide-file-shell="src/harbor.ts"]')!.dispatchEvent(hand());
    });
    await act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(shells()).toEqual(['src/harbor.ts', 'src/dock.ts', 'src/quay.ts']);
    expect(reached).not.toContain('src/dock.ts');
  });
}
