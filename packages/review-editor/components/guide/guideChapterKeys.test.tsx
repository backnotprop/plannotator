import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeGuideData } from '@plannotator/core/guide';
import type { DiffFile } from '@plannotator/guide-viewer/types';
import { GuideHostProvider, type GuideHostValue } from '@plannotator/guide-viewer/host';
import { GuideView } from '@plannotator/guide-viewer/GuideView';
import { useGuideChapterKeys, type GuideChapterStep } from './guide.shortcuts';

// J / K step through a guided review's chapters, through the review app's shortcut registry, as GuideScreen wires them.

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

const guide: CodeGuideData = {
  title: 'Three chapters',
  intent: 'Test intent.',
  sections: [
    { title: 'First', overview: '', diffs: [{ file: 'a.ts' }] },
    { title: 'Second', overview: '', diffs: [{ file: 'b.ts' }] },
    { title: 'Third', overview: '', diffs: [{ file: 'c.ts' }] },
  ],
  reviewed: [false, false, false],
};

let root: Root | null = null;
let container: HTMLElement | null = null;
let revealed: string[] = [];

afterEach(async () => {
  if (root !== null) await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  revealed = [];
  if (hasDom) document.body.innerHTML = '';
});

async function render(options: { guide?: CodeGuideData; drawGuide?: boolean; files?: DiffFile[] } = {}) {
  const shown = options.guide ?? guide;
  const host: GuideHostValue<Record<string, unknown>> = {
    files: options.files ?? [makeFile('a.ts'), makeFile('b.ts'), makeFile('c.ts')],
    DiffRenderer: FakeDiffRenderer as unknown as GuideHostValue<Record<string, unknown>>['DiffRenderer'],
    getDiffRendererProps: () => ({}),
    revealFile: null,
    onRevealFile: (path) => revealed.push(path),
  };
  const Harness = () => {
    const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
    const stepRef = useRef<GuideChapterStep | null>(null);
    useGuideChapterKeys(stepRef);
    return (
      <GuideHostProvider value={host}>
        {options.drawGuide !== false && (
          <GuideView
            guide={shown}
            reviewed={shown.reviewed}
            onToggleReviewed={() => {}}
            focusedFile={focusedFile}
            onFocusFile={setFocusedFile}
            chapterStepRef={stepRef}
          />
        )}
      </GuideHostProvider>
    );
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(<Harness />);
  });
}

async function press(key: 'j' | 'k', target: EventTarget = window): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

describe('guided review J / K', () => {
  test.skipIf(!hasDom)('J goes to the next chapter and K to the previous one', async () => {
    await render();
    const first = await press('j');
    expect(first.defaultPrevented).toBe(true);
    await press('j');
    await press('k');
    expect(revealed).toEqual(['b.ts', 'c.ts', 'b.ts']);
  });

  test.skipIf(!hasDom)('the first and last chapters are the ends: K on the first and J on the last stay there', async () => {
    await render();
    await press('k');
    expect(revealed).toEqual(['a.ts']);
    await press('j');
    await press('j');
    await press('j');
    expect(revealed).toEqual(['a.ts', 'b.ts', 'c.ts', 'c.ts']);
    await press('k');
    await press('k');
    await press('k');
    expect(revealed).toEqual(['a.ts', 'b.ts', 'c.ts', 'c.ts', 'b.ts', 'a.ts', 'a.ts']);
  });

  test.skipIf(!hasDom)('"Everything else" is the last stop after the numbered chapters', async () => {
    await render({
      guide: { ...guide, unplacedFiles: ['z.ts'] },
      files: [makeFile('a.ts'), makeFile('b.ts'), makeFile('c.ts'), makeFile('z.ts')],
    });
    for (let i = 0; i < 4; i += 1) await press('j');
    expect(revealed).toEqual(['b.ts', 'c.ts', 'z.ts', 'z.ts']);
  });

  test.skipIf(!hasDom)('ignored while typing in an input, a textarea or a contenteditable', async () => {
    await render();
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(input, textarea, editable);
    for (const field of [input, textarea, editable]) {
      const event = await press('j', field);
      expect(event.defaultPrevented).toBe(false);
      await press('k', field);
    }
    expect(revealed).toEqual([]);
    // Outside the fields the keys work again.
    await press('j');
    expect(revealed).toEqual(['b.ts']);
  });

  test.skipIf(!hasDom)('ignored with no guide open', async () => {
    await render({ drawGuide: false });
    const event = await press('j');
    await press('k');
    expect(event.defaultPrevented).toBe(false);
    expect(revealed).toEqual([]);
  });

  test.skipIf(!hasDom)('ignored once the guide is closed (the keys go with it)', async () => {
    await render();
    await act(async () => root?.unmount());
    root = null;
    const event = await press('j');
    expect(event.defaultPrevented).toBe(false);
    expect(revealed).toEqual([]);
  });
});
