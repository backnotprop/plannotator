import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeGuideData } from '@plannotator/core/guide';
import type { DiffFile } from './types';
import { GuideHostProvider, type GuideHostValue } from './host';

let latestCodeViewProps: Record<string, unknown>[] = [];
/** Stand-in diff renderer: records the props the guide chain hands it. */
function FakeDiffRenderer(props: Record<string, unknown>) {
  latestCodeViewProps.push(props);
  const files = props.files as DiffFile[];
  return <div data-testid="file-code-view" data-file={files[0]?.path} />;
}
import { GuideView, guideRevealOwner, resolveGuideSectionFiles } from './GuideView';
import { endPagePlaceHold, holdPagePlace } from './pagePlace';

const hasDom = typeof document !== 'undefined';

class FakeIntersectionObserver {
  static latest: FakeIntersectionObserver | null = null;

  private readonly callback: IntersectionObserverCallback;
  private readonly observed = new Set<Element>();

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.latest = this;
  }

  observe = (target: Element) => {
    this.observed.add(target);
  };

  unobserve = (target: Element) => {
    this.observed.delete(target);
  };

  disconnect = () => {
    this.observed.clear();
  };

  trigger(entries: Array<{ target: Element; isIntersecting: boolean }>) {
    const observedEntries = entries
      .filter(({ target }) => this.observed.has(target))
      .map(({ target, isIntersecting }) => ({ target, isIntersecting }) as IntersectionObserverEntry);
    this.callback(observedEntries, this as unknown as IntersectionObserver);
  }
}

function makeGuide(overrides: Partial<CodeGuideData> = {}): CodeGuideData {
  return {
    title: 'Persisted guide',
    intent: 'Test intent.',
    sections: [{ title: 'Core', overview: 'The heart.', diffs: [{ file: 'a.ts', summary: 'Changes A.' }] }],
    reviewed: [false],
    ...overrides,
  };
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

type HostOverrides = {
  files?: DiffFile[];
  guideRevealFile?: { path: string; token: number } | null;
  onGuideRevealFile?: (path: string) => void;
  allFilesActiveSearchMatch?: { id: string; filePath: string } | null;
  [passthrough: string]: unknown;
};

/** Build a GuideHost value: known host fields map onto the contract, anything else is forwarded to the renderer. */
function makeState(overrides: HostOverrides = {}): GuideHostValue<Record<string, unknown>> {
  const { files = [], guideRevealFile = null, onGuideRevealFile, allFilesActiveSearchMatch = null, ...passthrough } = overrides;
  return {
    files,
    DiffRenderer: FakeDiffRenderer as unknown as GuideHostValue<Record<string, unknown>>['DiffRenderer'],
    // Mirrors the in-app host, which also forwards the active match to the renderer.
    getDiffRendererProps: () => ({ ...passthrough, activeSearchMatch: allFilesActiveSearchMatch }),
    revealFile: guideRevealFile,
    onRevealFile: onGuideRevealFile,
    activeSearchMatch: allFilesActiveSearchMatch,
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  latestCodeViewProps = [];
  if (hasDom) document.body.innerHTML = '';
});

async function renderView(
  guide: CodeGuideData,
  options: {
    onRegenerate?: () => void;
    state?: GuideHostValue<Record<string, unknown>>;
    onFocusFile?: (path: string) => void;
    bare?: boolean;
    actionsHost?: HTMLElement | null;
    threadHeading?: boolean;
    sourceLine?: string;
    engineLabel?: string;
    fitFileHeights?: boolean;
    showReviewed?: boolean;
  } = {},
) {
  const Harness = () => {
    const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
    const handleFocusFile = React.useCallback((path: string) => {
      setFocusedFile(path);
      options.onFocusFile?.(path);
    }, [options.onFocusFile]);
    return (
      <GuideHostProvider value={options.state ?? makeState()}>
        <GuideView
          guide={guide}
          reviewed={guide.reviewed}
          onToggleReviewed={() => {}}
          focusedFile={focusedFile}
          onFocusFile={handleFocusFile}
          onRegenerate={options.onRegenerate}
          bare={options.bare}
          actionsHost={options.actionsHost}
          threadHeading={options.threadHeading}
          sourceLine={options.sourceLine}
          engineLabel={options.engineLabel}
          fitFileHeights={options.fitFileHeights}
          {...(options.showReviewed === undefined ? {} : { showReviewed: options.showReviewed })}
        />
      </GuideHostProvider>
    );
  };

  // A second render inside one test replaces the previous tree instead of leaking it into document.body.
  if (root !== null) await act(async () => root?.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
}

describe('resolveGuideSectionFiles', () => {
  test('preserves chapter order, separates unplaced files, and ignores stale or duplicate refs', () => {
    const guide = makeGuide({
      sections: [
        { title: 'First', overview: '', diffs: [{ file: 'b.ts' }, { file: 'missing.ts' }] },
        { title: 'Second', overview: '', diffs: [{ file: 'a.ts' }, { file: 'b.ts' }] },
      ],
      unplacedFiles: ['c.ts', 'a.ts'],
      reviewed: [false, false],
    });

    const resolved = resolveGuideSectionFiles(guide, [makeFile('a.ts'), makeFile('b.ts'), makeFile('c.ts')]);

    expect(resolved.sectionFiles.map((files) => files.map((file) => file.path))).toEqual([['b.ts'], ['a.ts']]);
    expect(resolved.unplacedFiles.map((file) => file.path)).toEqual(['c.ts']);
  });
});

/** A file of three hunks (lines 10, 40 and 90), each changing one line. */
function makeSplitFile(path: string): DiffFile {
  const hunk = (at: number, word: string) => `@@ -${at},1 +${at},1 @@\n-${word}\n+${word.toUpperCase()}\n`;
  return {
    path,
    patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk(10, 'one')}${hunk(40, 'two')}${hunk(90, 'three')}`,
    additions: 3,
    deletions: 3,
    status: 'modified',
  };
}

describe('a file split across chapters by hunk (#1908)', () => {
  const splitGuide = () =>
    makeGuide({
      sections: [
        { title: 'Feature', overview: '', diffs: [{ file: 'a.ts', summary: 'The feature.', hunks: [1, 3] }] },
        { title: 'Refactor', overview: '', diffs: [{ file: 'a.ts', summary: 'The refactor.', hunks: [2] }] },
      ],
      reviewed: [false, false],
    });

  test('each chapter shows only its own hunks, and hunks no chapter named fall to Everything else', () => {
    const resolved = resolveGuideSectionFiles(
      makeGuide({
        sections: [
          { title: 'Feature', overview: '', diffs: [{ file: 'a.ts', hunks: [1] }] },
          { title: 'Refactor', overview: '', diffs: [{ file: 'a.ts', hunks: [1, 2] }] },
        ],
        unplacedFiles: ['a.ts'],
        reviewed: [false, false],
      }),
      [makeSplitFile('a.ts')],
    );
    const shown = (files: DiffFile[]) => files.map((file) => [file.path, file.patch.includes('ONE'), file.patch.includes('TWO'), file.patch.includes('THREE')]);
    expect(shown(resolved.sectionFiles[0]!)).toEqual([['a.ts', true, false, false]]);
    // Hunk 1 keeps its first placement.
    expect(shown(resolved.sectionFiles[1]!)).toEqual([['a.ts', false, true, false]]);
    expect(shown(resolved.unplacedFiles)).toEqual([['a.ts', false, false, true]]);
    expect(resolved.sectionFiles[0]![0]!.additions).toBe(1);
  });

  test('a whole-file ref after the file was fully shown adds nothing', () => {
    const resolved = resolveGuideSectionFiles(
      makeGuide({
        sections: [
          { title: 'One', overview: '', diffs: [{ file: 'a.ts', hunks: [1, 2, 3] }] },
          { title: 'Two', overview: '', diffs: [{ file: 'a.ts' }] },
        ],
        reviewed: [false, false],
      }),
      [makeSplitFile('a.ts')],
    );
    expect(resolved.sectionFiles.map((files) => files.length)).toEqual([1, 0]);
    // Naming every hunk is the whole file, drawn as before.
    expect((resolved.sectionFiles[0]![0] as { guideHunks?: unknown }).guideHunks).toBeUndefined();
  });

  test.skipIf(!hasDom)('draws the file in both chapters, each box labelled with its hunks and handed only them', async () => {
    await renderView(splitGuide(), { state: makeState({ files: [makeSplitFile('a.ts')] }) });
    const tags = [...host!.querySelectorAll('[data-guide-file-hunks]')].map((el) => el.textContent);
    expect(tags).toEqual(['hunks 1, 3 of 3', 'hunk 2 of 3']);
    const chips = [...host!.querySelectorAll('[data-guide-chip-hunks]')].map((el) => el.textContent);
    expect(chips).toEqual(['hunks 1, 3 of 3', 'hunk 2 of 3']);
    expect(host!.querySelectorAll('[data-guide-file-shell="a.ts"]')).toHaveLength(2);
    const handed = latestCodeViewProps.map((props) => (props.files as DiffFile[])[0]!.patch);
    expect(handed.some((patch) => patch.includes('TWO') && !patch.includes('ONE'))).toBe(true);
    expect(handed.some((patch) => patch.includes('ONE') && patch.includes('THREE') && !patch.includes('TWO'))).toBe(true);
  });

  test('a reveal opens the chapter whose hunks hold the lines, else the one asked for, else the first', () => {
    const resolved = resolveGuideSectionFiles(splitGuide(), [makeSplitFile('a.ts')]);
    expect(guideRevealOwner(resolved, 'a.ts')).toBe(0);
    expect(guideRevealOwner(resolved, 'a.ts', undefined, 1)).toBe(1);
    // Line 40 is hunk 2 (the second chapter), whatever chapter the jump came from.
    expect(guideRevealOwner(resolved, 'a.ts', { start: 40, end: 40 }, 0)).toBe(1);
    expect(guideRevealOwner(resolved, 'a.ts', { start: 90, end: 90 }, 1)).toBe(0);
    expect(guideRevealOwner(resolved, 'gone.ts')).toBe(-1);
  });
});

describe('GuideView persistence affordances (#1112)', () => {
  test.skipIf(!hasDom)('renders the Saved chip only when persisted, and no outdated hint either way', async () => {
    await renderView(makeGuide());
    expect(host!.textContent).not.toContain('Saved');
    expect(host!.textContent).not.toContain('Generated on a different version');

    await renderView(makeGuide({ saved: true }));
    expect(host!.textContent).toContain('Saved');
    expect(host!.textContent).not.toContain('Generated on a different version');
  });

  test.skipIf(!hasDom)('renders the outdated hint with a wired Regenerate action when moved', async () => {
    let regenerated = 0;
    await renderView(makeGuide({ saved: true, moved: true }), { onRegenerate: () => { regenerated += 1; } });
    const regenerate = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Regenerate');
    expect(regenerate).not.toBeNull();
    await act(async () => regenerate!.click());
    expect(regenerated).toBe(1);
  });

  test.skipIf(!hasDom)('moved without a regenerate handler renders no action', async () => {
    await renderView(makeGuide({ saved: true, moved: true }));
    expect([...host!.querySelectorAll('button')].find((button) => button.textContent === 'Regenerate')).toBeUndefined();
  });
});

describe('GuideView section count', () => {
  test.skipIf(!hasDom)('numbers the cards against the sections the header counts; "Everything else" is unnumbered', async () => {
    const guide = makeGuide({
      sections: [
        { title: 'First', overview: '', diffs: [{ file: 'a.ts' }] },
        { title: 'Second', overview: '', diffs: [{ file: 'b.ts' }] },
      ],
      unplacedFiles: ['c.ts'],
      reviewed: [false, false],
    });
    await renderView(guide, { state: makeState({ files: [makeFile('a.ts'), makeFile('b.ts'), makeFile('c.ts')] }) });
    const text = host!.textContent ?? '';
    expect(text).toContain('2 sections');
    expect(text).toContain('01 / 02');
    expect(text).toContain('02 / 02');
    expect(text).not.toContain('/ 03');
  });
});

describe('GuideView per-file windowing', () => {
  test.skipIf(!hasDom)('keeps 250 file shells while mounting only a bounded one-file CodeView window', async () => {
    const files = Array.from({ length: 250 }, (_, index) => makeFile(`src/file-${index}.ts`));
    const groups = [74, 38, 19, 30, 42, 47];
    let offset = 0;
    const sections = groups.map((count, sectionIndex) => {
      const sectionFiles = files.slice(offset, offset + count);
      offset += count;
      return {
        title: `Chapter ${sectionIndex + 1}`,
        overview: 'Virtualized chapter.',
        diffs: sectionFiles.map((file) => ({ file: file.path, summary: `Summary for ${file.path}` })),
      };
    });
    const guide = makeGuide({ sections, reviewed: groups.map(() => false) });

    await renderView(guide, { state: makeState({ files }) });

    expect(host!.querySelectorAll('[data-guide-file-shell]')).toHaveLength(250);
    const mounted = host!.querySelectorAll('[data-testid="file-code-view"]');
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThanOrEqual(8);
    expect(latestCodeViewProps.every((props) => (props.files as DiffFile[]).length === 1)).toBe(true);
    expect(host!.querySelectorAll('diffs-container')).toHaveLength(0);
  });

  test.skipIf(!hasDom)('force-mounts an offscreen file before passing its tokenized reveal target', async () => {
    const files = Array.from({ length: 20 }, (_, index) => makeFile(`src/file-${index}.ts`));
    const target = files[19];
    const guide = makeGuide({
      sections: [{
        title: 'Large chapter',
        overview: '',
        diffs: files.map((file) => ({ file: file.path })),
      }],
      reviewed: [false],
    });

    await renderView(guide, {
      state: makeState({ files, guideRevealFile: { path: target.path, token: 7 } }),
    });

    const targeted = latestCodeViewProps.find(
      (props) => (props.files as DiffFile[])[0]?.path === target.path && props.fileScrollTarget != null,
    );
    expect(targeted?.fileScrollTarget).toEqual({ filePath: target.path, token: 7 });
    expect(host!.querySelectorAll('[data-testid="file-code-view"]').length).toBeLessThanOrEqual(8);
  });

  test.skipIf(!hasDom)('a reviewed chapter stays collapsed until navigation reveals it', async () => {
    const files = [makeFile('a.ts')];
    const guide = makeGuide({ reviewed: [true] });
    const baseState = makeState({ files });
    await renderView(guide, { state: baseState });
    expect(host!.querySelectorAll('[data-testid="file-code-view"]')).toHaveLength(0);

    await act(async () => {
      root!.render(
        <GuideHostProvider value={makeState({ files, guideRevealFile: { path: 'a.ts', token: 1 } })}>
          <GuideView
            guide={guide}
            reviewed={guide.reviewed}
            onToggleReviewed={() => {}}
            focusedFile={null}
            onFocusFile={() => {}}
          />
        </GuideHostProvider>,
      );
    });
    expect(host!.querySelectorAll('[data-testid="file-code-view"]')).toHaveLength(1);
  });

  test.skipIf(!hasDom)('routes a file chip through the shared reveal channel', async () => {
    const reveals: string[] = [];
    const files = [makeFile('a.ts')];
    await renderView(makeGuide(), {
      state: makeState({ files, onGuideRevealFile: (path) => reveals.push(path) }),
    });

    const chip = host!.querySelector<HTMLButtonElement>('button[title^="a.ts"]');
    expect(chip).not.toBeNull();
    await act(async () => chip!.click());
    expect(reveals).toEqual(['a.ts']);
  });

  test.skipIf(!hasDom)('reveals, mounts, and activates an offscreen search result', async () => {
    const files = Array.from({ length: 20 }, (_, index) => makeFile(`src/file-${index}.ts`));
    const target = files[19];
    const match = {
      id: `${target.path}:addition:1:0:0`,
      filePath: target.path,
      side: 'addition' as const,
      lineNumber: 1,
      text: 'new',
      matchStart: 0,
      matchEnd: 3,
      snippet: 'new',
    };
    const guide = makeGuide({
      sections: [{
        title: 'Large chapter',
        overview: '',
        diffs: files.map((file) => ({ file: file.path })),
      }],
      reviewed: [false],
    });

    await renderView(guide, {
      state: makeState({
        files,
        activeSearchMatchId: match.id,
        allFilesActiveSearchMatch: match,
        searchMatches: [match],
      }),
    });

    const targetProps = [...latestCodeViewProps].reverse().find(
      (props) => (props.files as DiffFile[])[0]?.path === target.path,
    );
    expect(targetProps?.fileScrollTarget).toEqual({ filePath: target.path, token: 1 });
    expect(targetProps?.activeSearchMatch).toEqual(match);
    expect(targetProps?.isActive).toBe(true);
  });

  test.skipIf(!hasDom)('updates the fallback window while scrolling without IntersectionObserver', async () => {
    const originalObserver = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: undefined });

    try {
      const files = Array.from({ length: 20 }, (_, index) => makeFile(`src/file-${index}.ts`));
      const guide = makeGuide({
        sections: [{
          title: 'Large chapter',
          overview: '',
          diffs: files.map((file) => ({ file: file.path })),
        }],
        reviewed: [false],
      });
      await renderView(guide, { state: makeState({ files }) });

      const shells = [...host!.querySelectorAll<HTMLElement>('[data-guide-file-shell]')];
      shells.forEach((shell, index) => {
        const top = index === 19 ? 100 : 5_000 + index * 100;
        shell.getBoundingClientRect = () => ({
          x: 0,
          y: top,
          top,
          right: 800,
          bottom: top + 80,
          left: 0,
          width: 800,
          height: 80,
          toJSON: () => ({}),
        });
      });

      await act(async () => {
        window.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      expect(host!.querySelector(`[data-testid="file-code-view"][data-file="${files[19].path}"]`)).not.toBeNull();
      // Far from the view: no CodeView, count or no count.
      expect(host!.querySelector(`[data-testid="file-code-view"][data-file="${files[10].path}"]`)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        value: originalObserver,
      });
    }
  });

  test.skipIf(!hasDom)('pins the focused card and restores collapsed state after a real eviction', async () => {
    const originalObserver = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: FakeIntersectionObserver,
    });

    try {
      const files = Array.from({ length: 20 }, (_, index) => makeFile(`src/file-${index}.ts`));
      const guide = makeGuide({
        sections: [{
          title: 'Large chapter',
          overview: '',
          diffs: files.map((file) => ({ file: file.path })),
        }],
        reviewed: [false],
      });
      await renderView(guide, { state: makeState({ files }) });

      const observer = FakeIntersectionObserver.latest;
      expect(observer).not.toBeNull();
      const shells = [...host!.querySelectorAll<HTMLElement>('[data-guide-file-shell]')];
      await act(async () => {
        observer!.trigger(shells.map((target, index) => ({ target, isIntersecting: index < 8 })));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      const focusedBefore = host!.querySelector<HTMLElement>(
        `[data-testid="file-code-view"][data-file="${files[0].path}"]`,
      );
      expect(focusedBefore).not.toBeNull();

      const fileOneProps = [...latestCodeViewProps].reverse().find(
        (props) => (props.files as DiffFile[])[0]?.path === files[1].path,
      );
      await act(async () => {
        (fileOneProps!.onFileCollapsedChange as (path: string, collapsed: boolean) => void)(files[1].path, true);
      });

      // Let the old 1.5s force-mount lease expire; only the focus pin may keep
      // file 0 alive when the observer moves the near window away.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_550));
      });
      await act(async () => {
        observer!.trigger(shells.map((target, index) => ({
          target,
          isIntersecting: index >= 8 && index < 16,
        })));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      expect(host!.querySelector(`[data-testid="file-code-view"][data-file="${files[0].path}"]`)).toBe(focusedBefore);
      expect(host!.querySelector(`[data-testid="file-code-view"][data-file="${files[1].path}"]`)).toBeNull();
      // The eight in the window, and the focused file beside them.
      expect(host!.querySelectorAll('[data-testid="file-code-view"]').length).toBe(9);

      await act(async () => {
        observer!.trigger(shells.map((target, index) => ({
          target,
          isIntersecting: index === 1 || (index >= 8 && index < 15),
        })));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      const remountedFileOneProps = [...latestCodeViewProps].reverse().find(
        (props) => (props.files as DiffFile[])[0]?.path === files[1].path,
      );
      expect(remountedFileOneProps?.mountCollapsed).toBe(true);
    } finally {
      FakeIntersectionObserver.latest = null;
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        value: originalObserver,
      });
    }
  });

  test.skipIf(!hasDom)('only the focused file enables CodeView keyboard handling', async () => {
    const files = [makeFile('a.ts'), makeFile('b.ts')];
    const guide = makeGuide({
      sections: [
        { title: 'A', overview: '', diffs: [{ file: 'a.ts' }] },
        { title: 'B', overview: '', diffs: [{ file: 'b.ts' }] },
      ],
      reviewed: [false, false],
    });
    await renderView(guide, { state: makeState({ files }) });

    const codeViews = [...host!.querySelectorAll<HTMLElement>('[data-testid="file-code-view"]')];
    expect(codeViews).toHaveLength(2);
    const latestByFile = new Map<string, Record<string, unknown>>();
    for (const props of latestCodeViewProps) {
      const path = (props.files as DiffFile[])[0]?.path;
      if (path) latestByFile.set(path, props);
    }
    expect(latestByFile.get('a.ts')?.isActive).toBe(true);
    expect(latestByFile.get('b.ts')?.isActive).toBe(false);
  });
});

describe('GuideView global comments', () => {
  // Guards the button leaking into hosts that take no comments (guides.show, the VS Code reader), a read-only
  // review still offering it, and the composer opening anywhere but on the button.
  test.skipIf(!hasDom)('draws the Global comment button and the list only for a host that passes them', async () => {
    await renderView(makeGuide());
    expect(host!.querySelector('[data-guide-global-comment-add]')).toBeNull();
    expect(host!.querySelector('[data-guide-global-comments]')).toBeNull();

    const anchors: HTMLElement[] = [];
    const chosen: string[] = [];
    await renderView(makeGuide(), {
      state: {
        ...makeState(),
        globalComments: { comments: [{ id: 'g1', text: 'Split it in two.' }], onAdd: (anchor) => anchors.push(anchor), onSelect: (id) => chosen.push(id) },
      },
    });
    const add = host!.querySelector<HTMLButtonElement>('[data-guide-global-comment-add]')!;
    expect(add.textContent).toBe('Global comment');
    await act(async () => add.click());
    expect(anchors).toEqual([add]);
    const list = host!.querySelector('[data-guide-global-comments]')!;
    // Under the header, before the first section.
    expect(list.compareDocumentPosition(host!.querySelector('[data-guide-section]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => list.querySelector<HTMLButtonElement>('[data-guide-global-comment="g1"] button')!.click());
    expect(chosen).toEqual(['g1']);

    // Read-only: the comments stay, the button goes.
    await renderView(makeGuide(), { state: { ...makeState(), globalComments: { comments: [{ id: 'g1', text: 'Split it in two.' }] } } });
    expect(host!.querySelector('[data-guide-global-comment-add]')).toBeNull();
    expect(host!.querySelector('[data-guide-global-comments]')!.textContent).toContain('Split it in two.');
  });
});

/** A new file of `rows` lines, as git writes it: five header lines before the hunk. */
function addedFile(path: string, rows: number): DiffFile {
  const body = Array.from({ length: rows }, (_, i) => `+line ${i + 1}`).join('\n');
  return {
    path,
    patch: `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${rows} @@\n${body}\n`,
    additions: rows,
    deletions: 0,
    status: 'added',
  };
}

const box = (path: string) => host!.querySelector<HTMLElement>(`[data-guide-file-shell="${path}"] [data-guide-code-view-mounted]`)!;
// A fitted, mounted box follows its content: what it holds is a floor. Otherwise a fixed height.
const boxHeight = (path: string) => box(path).style.minHeight || box(path).style.height;

describe('GuideView threadHeading (the Inbox review, under its top bar)', () => {
  const overview = { overview: { text: 'How the change fits together.' } };
  const headActions = () => <button data-testid="head-action">Show me</button>;

  // Guards the seam reaching the hosts that did not ask for it: the review app, guides.show and VS Code draw this path.
  test.skipIf(!hasDom)('off: the heading, its Overview label and its counts as before, and no head actions', async () => {
    await renderView(makeGuide(overview), { state: { ...makeState(), renderHeadActions: headActions }, engineLabel: 'Claude Code', sourceLine: 'repo · main' });
    expect(host!.querySelector('[data-guide-heading]')).toBeNull();
    expect(host!.querySelector('h1')?.textContent).toBe('Persisted guide');
    expect(host!.textContent).toContain('1 section');
    expect(host!.querySelector('[data-guide-overview] h2')?.textContent).toBe('Overview');
    expect(host!.querySelector('[data-testid="head-action"]')).toBeNull();
  });

  // Guards the owner's order (Show me, then Global comment) and the one line of facts that says what is being reviewed.
  test.skipIf(!hasDom)('on: the intent is the title, the facts sit on one line with the branch, and the actions sit on the title row in order', async () => {
    const state: GuideHostValue<Record<string, unknown>> = { ...makeState(), renderHeadActions: headActions, globalComments: { comments: [], onAdd: () => {} } };
    await renderView(makeGuide(overview), { threadHeading: true, state, engineLabel: 'Claude Code · claude-opus-5', sourceLine: 'charges · master · main...HEAD' });
    const heading = host!.querySelector('[data-guide-heading]')!;
    expect(heading.querySelector('h1')?.textContent).toBe('Test intent.');
    expect([...heading.querySelectorAll('[data-guide-facts] > span:not([aria-hidden])')].map((fact) => fact.textContent)).toEqual(['Written by Claude Code', 'claude-opus-5', 'charges', 'master', 'main...HEAD']);
    const buttons = [...heading.querySelectorAll('.gv-tools button')].map((button) => button.textContent?.trim());
    expect(buttons).toEqual(['Show me', 'Global comment']);
    // One Global comment: the row above the old title is not drawn as well.
    expect(host!.querySelectorAll('[data-guide-global-comment-add]')).toHaveLength(1);
    // The menu in the host's top bar names the overview: no label over the prose, no counts line.
    expect(host!.querySelector('[data-guide-overview] h2')).toBeNull();
    expect(host!.querySelector('[data-guide-overview]')?.textContent).toContain('How the change fits together.');
    expect(host!.textContent).not.toContain('1 section');
  });

  test.skipIf(!hasDom)('a guide moved since it was written says so among the facts', async () => {
    await renderView(makeGuide({ moved: true }), { threadHeading: true });
    expect(host!.querySelector('[data-guide-facts]')?.textContent).toContain('Generated on a different version of this branch');
  });
});

describe('GuideView showReviewed (the Inbox walkthrough: nothing to review)', () => {
  const reviewedButtons = () => [...host!.querySelectorAll('button')].filter((button) => /Mark as reviewed|Un-mark as reviewed/.test(button.getAttribute('title') ?? button.getAttribute('aria-label') ?? ''));

  // Guards the hosts that never pass it (the review app, guides.show, VS Code, an Inbox review): each chapter keeps its tick.
  test.skipIf(!hasDom)('by default each chapter has its Reviewed tick', async () => {
    await renderView(makeGuide(), { threadHeading: true });
    expect(reviewedButtons()).toHaveLength(1);
    expect(reviewedButtons()[0]!.textContent).toContain('Reviewed');
  });

  // Guards the walkthrough: no tick on a chapter, open or folded, even one stored as reviewed.
  test.skipIf(!hasDom)('off: no chapter has a Reviewed tick, and a chapter stored as reviewed opens rather than folding', async () => {
    await renderView(makeGuide({ reviewed: [true] }), { threadHeading: true, showReviewed: false });
    expect(reviewedButtons()).toHaveLength(0);
    expect(host!.textContent).not.toContain('Reviewed');
    expect(host!.querySelector('[data-guide-section-grid]')).not.toBeNull();
  });
});

describe('GuideView bare (the Inbox PR page)', () => {
  // Guards the empty band under a short file on the PR page (#2615): the box was sized by an estimate that counted
  // git's header lines and a 150px floor, so a 5-line file stood in a 304px box.
  test.skipIf(!hasDom)('a file box is as tall as its diff: the hunk rows first, then the height the renderer reports', async () => {
    const guide = makeGuide({ sections: [{ title: 'Every changed file', overview: '', diffs: [{ file: 'm.sql' }, { file: 's.ts' }] }] });
    const files = [addedFile('m.sql', 5), addedFile('s.ts', 10)];
    await renderView(guide, { bare: true, state: makeState({ files }) });
    // Before a measure: 5 and 10 rows of 20px, the 32px header, the list's padding and the border, as the browser lays it out.
    expect(boxHeight('m.sql')).toBe('150px');
    expect(boxHeight('s.ts')).toBe('250px');

    const report = (path: string) => latestCodeViewProps.filter((p) => (p.files as DiffFile[])[0]?.path === path).at(-1)!.onContentHeightChange as (h: number) => void;
    // Inline comments, wrapped lines and opened gaps grow the content: the box follows, with no limit, and nothing scrolls inside it.
    await act(async () => report('m.sql')(300));
    expect(boxHeight('m.sql')).toBe('318px');
    await act(async () => report('m.sql')(40000));
    expect(box('m.sql').style.height).toBe('');
    expect(boxHeight('m.sql')).toBe('40018px');
    expect(box('m.sql').className).not.toContain('overflow-hidden');
    expect(latestCodeViewProps.at(-1)!.scrollsWithPage).toBe(true);
  });

  // Guards the PR page's seam (approval pr-view-one-surface): a flush host's box holds the renderer's height and nothing
  // more, so the next file's header meets the last code row with no strip of box padding between.
  test.skipIf(!hasDom)('a flush host: the box is exactly what the renderer reports, with no border or padding', async () => {
    const guide = makeGuide({ sections: [{ title: 'Every changed file', overview: '', diffs: [{ file: 'm.sql' }] }] });
    await renderView(guide, { bare: true, state: { ...makeState({ files: [addedFile('m.sql', 5)] }), flushFiles: true } });
    // Before a measure: 5 rows of 20px and the 32px header, without the bordered box's 18px.
    expect(boxHeight('m.sql')).toBe('132px');
    const report = latestCodeViewProps.at(-1)!.onContentHeightChange as (h: number) => void;
    await act(async () => report(300));
    expect(boxHeight('m.sql')).toBe('300px');
    expect(box('m.sql').className).not.toMatch(/\b(border|py-2|rounded-lg)\b/);
  });

  // Guards the Inbox's guided review in a thread (not bare) getting the fit through the opt-in.
  test.skipIf(!hasDom)('a host opts in without bare: the box fits, the heading stays', async () => {
    const guide = makeGuide({ sections: [{ title: 'One', overview: '', diffs: [{ file: 'm.sql' }] }] });
    await renderView(guide, { fitFileHeights: true, state: makeState({ files: [addedFile('m.sql', 5)] }) });
    expect(boxHeight('m.sql')).toBe('150px');
    expect(host!.querySelector('h1')).not.toBeNull();
    expect(latestCodeViewProps.at(-1)!.onContentHeightChange).toBeFunction();
  });

  // Guards the row being read moving when a box above mounts: with a reader the viewer draws an arrow row after the last hunk.
  test.skipIf(!hasDom)('with a reader of whole files, a changed file\'s first estimate holds the arrow row after its last hunk', async () => {
    const guide = makeGuide({ sections: [{ title: 'One', overview: '', diffs: [{ file: 'a.ts' }] }] });
    const patch = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n';
    const file: DiffFile = { path: 'a.ts', patch, additions: 1, deletions: 1, status: 'modified' };
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle: 'split' } });
    const without = Number.parseFloat(boxHeight('a.ts'));
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle: 'split', opensWholeFiles: true } });
    expect(Number.parseFloat(boxHeight('a.ts'))).toBe(without + 20);
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [{ ...file, status: 'renamed', oldPath: 'b.ts' }] }), diffStyle: 'split', opensWholeFiles: true } });
    expect(Number.parseFloat(boxHeight('a.ts'))).toBe(without + 20);
    // Nothing more to open in a file with one side.
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [{ ...file, status: 'added' }] }), diffStyle: 'split', opensWholeFiles: true } });
    expect(Number.parseFloat(boxHeight('a.ts'))).toBe(without);
  });

  // Guards the Split over-count: a replaced line is one row in Split, two in Unified; before a measure the box follows the host's layout.
  test.skipIf(!hasDom)('the first estimate follows the layout the host draws: Split pairs removed and added lines', async () => {
    const patch = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,4 +1,5 @@\n ctx\n-a\n-b\n+A\n+B\n+C\n ctx2\n-d\n';
    const file: DiffFile = { path: 'a.ts', patch, additions: 3, deletions: 3, status: 'modified' };
    const guide = makeGuide({ sections: [{ title: 'One', overview: '', diffs: [{ file: 'a.ts' }] }] });
    // Rows: ctx, ctx2, then 3 (max of 2 removed, 3 added) and 1 → 6 in Split; ctx, ctx2, 5 and 1 → 8 in Unified.
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle: 'split' } });
    expect(boxHeight('a.ts')).toBe(`${50 + 6 * 20}px`);
    await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle: 'unified' } });
    expect(boxHeight('a.ts')).toBe(`${50 + 8 * 20}px`);
  });

  // Guards a modified file growing on its first mount: the separators above and between hunks are 20 px each, with no gaps around them.
  test.skipIf(!hasDom)('the first estimate counts the separator above a first hunk and those between hunks', async () => {
    const hunk = (at: number) => `@@ -${at},2 +${at},2 @@\n ctx\n-a\n+b\n`;
    const patchOf = (...ats: number[]) => `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n${ats.map(hunk).join('')}`;
    const guide = makeGuide({ sections: [{ title: 'One', overview: '', diffs: [{ file: 'a.ts' }] }] });
    const box = async (patch: string) => {
      const file: DiffFile = { path: 'a.ts', patch, additions: 1, deletions: 1, status: 'modified' };
      await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle: 'unified' } });
      return boxHeight('a.ts');
    };
    // Each hunk draws three rows in Unified.
    expect(await box(patchOf(1))).toBe(`${50 + 3 * 20}px`);
    expect(await box(patchOf(10))).toBe(`${50 + 3 * 20 + 20}px`);
    expect(await box(patchOf(1, 30))).toBe(`${50 + 6 * 20 + 20}px`);
    expect(await box(patchOf(10, 30, 50))).toBe(`${50 + 9 * 20 + 3 * 20}px`);
  });

  // Guards the same growth on a file with no final newline: the viewer draws that note as a row of its own.
  test.skipIf(!hasDom)('the first estimate gives a "No newline" note its row, on the side it follows', async () => {
    const NOTE = '\\ No newline at end of file\n';
    const guide = makeGuide({ sections: [{ title: 'One', overview: '', diffs: [{ file: 'a.ts' }] }] });
    const box = async (body: string, diffStyle: 'split' | 'unified') => {
      const file: DiffFile = { path: 'a.ts', patch: `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n${body}`, additions: 1, deletions: 1, status: 'modified' };
      await renderView(guide, { fitFileHeights: true, state: { ...makeState({ files: [file] }), diffStyle } });
      return boxHeight('a.ts');
    };
    // As measured in the browser.
    const oldSide = `-a\n${NOTE}+a\n`;
    const bothSides = `-a\n${NOTE}+b\n${NOTE}`;
    const afterContext = `-a\n+b\n c\n${NOTE}`;
    expect(await box(oldSide, 'unified')).toBe('110px');
    expect(await box(oldSide, 'split')).toBe('90px');
    expect(await box(bothSides, 'unified')).toBe('130px');
    expect(await box(bothSides, 'split')).toBe('90px');
    expect(await box(afterContext, 'unified')).toBe('130px');
    expect(await box(afterContext, 'split')).toBe('110px');
  });

  // A commented file back in the outer window: 20 files so the window runs, frames by hand once it is back.
  // Each test waits out the mount lease, up to twice, hence the explicit timeouts.
  async function withCommentedFile(run: (file: {
    path: string;
    report: (height: number) => Promise<void>;
    frame: () => Promise<void>;
    /** The file's CodeView unmounted (the box keeps its height). */
    away: () => Promise<void>;
    /** Brought back by focus; from here frames run by hand. */
    back: () => Promise<void>;
  }) => Promise<void>) {
    const originalObserver = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: FakeIntersectionObserver });
    const realFrame = globalThis.requestAnimationFrame;
    const realCancel = globalThis.cancelAnimationFrame;
    try {
      const files = Array.from({ length: 20 }, (_, index) => addedFile(`src/file-${index}.ts`, 5));
      const guide = makeGuide({ sections: [{ title: 'Large', overview: '', diffs: files.map((file) => ({ file: file.path })) }] });
      await renderView(guide, { fitFileHeights: true, state: makeState({ files }) });
      const observer = FakeIntersectionObserver.latest!;
      const shells = [...host!.querySelectorAll<HTMLElement>('[data-guide-file-shell]')];
      const near = (matches: (index: number) => boolean) => act(async () => {
        observer.trigger(shells.map((target, index) => ({ target, isIntersecting: matches(index) })));
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      const path = files[1]!.path;
      const props = () => [...latestCodeViewProps].reverse().find((p) => (p.files as DiffFile[])[0]?.path === path)!;
      const mountedView = () => host!.querySelector(`[data-testid="file-code-view"][data-file="${path}"]`);
      const queued = new Map<number, FrameRequestCallback>();
      let frameId = 0;
      const realFrames = () => {
        globalThis.requestAnimationFrame = realFrame;
        globalThis.cancelAnimationFrame = realCancel;
      };
      await near((index) => index < 8);
      // The file with its comments drawn.
      await act(async () => (props().onContentHeightChange as (h: number) => void)(400));
      expect(boxHeight(path)).toBe('418px');
      await run({
        path,
        report: (height) => act(async () => (props().onContentHeightChange as (h: number) => void)(height)),
        // happy-dom's frames run at once, and the wait is counted in frames.
        frame: () => act(async () => {
          const due = [...queued.values()];
          queued.clear();
          for (const callback of due) callback(0);
        }),
        away: async () => {
          // Past the mount lease; the viewport manager moves the window on real frames.
          realFrames();
          await act(async () => {
            shells[8]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 1_550));
          });
          await near((index) => index >= 8 && index < 16);
          expect(mountedView()).toBeNull();
        },
        back: async () => {
          realFrames();
          await act(async () => {
            shells[1]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 25));
          });
          expect(mountedView()).not.toBeNull();
          globalThis.requestAnimationFrame = (callback) => {
            frameId += 1;
            queued.set(frameId, callback);
            return frameId;
          };
          globalThis.cancelAnimationFrame = (id) => void queued.delete(id);
        },
      });
    } finally {
      globalThis.requestAnimationFrame = realFrame;
      globalThis.cancelAnimationFrame = realCancel;
      FakeIntersectionObserver.latest = null;
      Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: originalObserver });
    }
  }

  // Guards a commented file's box dipping for a frame: a remounted CodeView first reports its layout before its
  // inline comments are drawn. A growth ends the wait; a real shrink then lands at once.
  test.skipIf(!hasDom)('after a remount a shrinking report waits, and a growth ends the wait', async () => {
    await withCommentedFile(async ({ path, report, away, back }) => {
      await away();
      expect(boxHeight(path)).toBe('418px');
      await back();
      await report(157);
      expect(boxHeight(path)).toBe('418px');
      await report(410);
      expect(boxHeight(path)).toBe('428px');
      await report(300);
      expect(boxHeight(path)).toBe('318px');
    });
  }, 15_000);

  // Guards a real shrink never landing, or landing before the viewer has drawn.
  test.skipIf(!hasDom)('after a remount a shrink alone lands two frames later', async () => {
    await withCommentedFile(async ({ path, report, frame, away, back }) => {
      await away();
      await back();
      await report(157);
      await frame();
      expect(boxHeight(path)).toBe('418px');
      await frame();
      expect(boxHeight(path)).toBe('175px');
    });
  }, 15_000);

  // Guards the box settling on a stale height: only the last report of the wait counts.
  test.skipIf(!hasDom)('after a remount the latest shrinking report is the one that lands', async () => {
    await withCommentedFile(async ({ path, report, frame, away, back }) => {
      await away();
      await back();
      await report(157);
      await report(200);
      expect(boxHeight(path)).toBe('418px');
      await frame();
      await frame();
      expect(boxHeight(path)).toBe('218px');
    });
  }, 15_000);

  // Guards a wait outliving its CodeView: gone again before the frames ran, the box keeps its height.
  test.skipIf(!hasDom)('a shrink still waiting when the file unmounts never lands', async () => {
    await withCommentedFile(async ({ path, report, frame, away, back }) => {
      await away();
      await back();
      await report(157);
      await away();
      await frame();
      await frame();
      expect(boxHeight(path)).toBe('418px');
    });
  }, 15_000);

  // Guards the page shifting under a folded file that leaves the outer window: its box kept the header's height alone,
  // dropping what the renderer draws under it while folded (a generated file's strip, a lockfile's package changes).
  test.skipIf(!hasDom)('a folded file away from the window keeps the height it last drew', async () => {
    await withCommentedFile(async ({ path, report, away }) => {
      const props = [...latestCodeViewProps].reverse().find((p) => (p.files as DiffFile[])[0]?.path === path)!;
      await act(async () => (props.onFileCollapsedChange as (file: string, collapsed: boolean) => void)(path, true));
      await report(120);
      expect(boxHeight(path)).toBe('138px');
      await away();
      expect(boxHeight(path)).toBe('138px');
    });
  }, 15_000);

  // Guards the opened lines being lost: the viewer holds them, so leaving the outer window closed the gap, the box
  // shrank under the reader, the file below jumped and the file was read again.
  for (const marker of ['data-expand-button', 'data-unmodified-lines']) test.skipIf(!hasDom)(`a file whose gap was opened (${marker}) stays mounted past the window, and the files near the viewport still mount`, async () => {
    await withCommentedFile(async ({ path, away }) => {
      const arrow = document.createElement('button');
      arrow.setAttribute(marker, '');
      const view = host!.querySelector(`[data-testid="file-code-view"][data-file="${path}"]`)!;
      view.appendChild(arrow);
      await act(async () => arrow.click());
      // The helper's own check that the file left the window fails here, which is the point.
      await away().catch(() => {});
      expect(host!.querySelector(`[data-testid="file-code-view"][data-file="${path}"]`)).not.toBeNull();
      expect(boxHeight(path)).toBe('418px');
      expect(host!.querySelectorAll('[data-testid="file-code-view"]').length).toBe(9);
    });
  }, 15_000);

  describe('the reader\'s place', () => {
    const box = () => host!.querySelector<HTMLElement>('[data-guide-code-view-mounted]')!;
    /** The page, a box `top` px from its top, and what a ResizeObserver would say when the box's height changes. */
    async function placed(top: number, height: number, below: () => number = () => 9_000) {
      const heard: (() => void)[] = [];
      const savedObserver = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
          heard.push(() => this.callback([], this as unknown as ResizeObserver));
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
      const guide = makeGuide({ sections: [{ title: 'Every changed file', overview: '', diffs: [{ file: 'a.ts' }] }] });
      const page = document.createElement('div');
      page.style.overflowY = 'auto';
      document.body.appendChild(page);
      let scrolled = 5_000;
      Object.defineProperty(page, 'scrollTop', { configurable: true, get: () => scrolled, set: (next: number) => void (scrolled = next) });
      // A view 1,000 px tall; the page ends `below` px under it.
      Object.defineProperty(page, 'clientHeight', { configurable: true, get: () => 1_000 });
      Object.defineProperty(page, 'scrollHeight', { configurable: true, get: () => scrolled + 1_000 + below() });
      page.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
      let boxHeightNow = height;
      await renderView(guide, { fitFileHeights: true, state: makeState({ files: [makeFile('a.ts')] }) });
      page.appendChild(host!);
      Object.defineProperty(box(), 'offsetHeight', { configurable: true, get: () => boxHeightNow });
      box().getBoundingClientRect = () => ({ top }) as DOMRect;
      const again = () => heard.forEach((say) => say());
      // The card's first look at its height, in that page.
      again();
      scrolled = 5_000;
      return {
        page,
        top: () => scrolled,
        grow: (next: number) => {
          boxHeightNow = next;
          again();
        },
        restore: () => {
          globalThis.ResizeObserver = savedObserver;
          page.remove();
        },
      };
    }

    // Guards the row being read moving: browsers do not hold it on this scroller (Safari never does).
    test.skipIf(!hasDom)('a box wholly above the viewport that changes height moves the page by as much; one in view does not', async () => {
      const above = await placed(-900, 500);
      try {
        above.grow(620);
        expect(above.top()).toBe(5_120);
        above.grow(600);
        expect(above.top()).toBe(5_100);
      } finally {
        above.restore();
      }
      const inView = await placed(-100, 500);
      try {
        inView.grow(620);
        expect(inView.top()).toBe(5_000);
      } finally {
        inView.restore();
      }
    }, 15_000);

    // Guards Whole file in the review app's guide: every box changes at once and the hold alone puts the page back
    // (pagePlace.ts); a box adding its growth too sent the reader to the end of the page. After it, boxes keep the place.
    test.skipIf(!hasDom)('while Whole file holds the reader\'s line a box above the viewport moves nothing, and after it moves the page again', async () => {
      const above = await placed(-900, 500);
      try {
        const release = holdPagePlace(above.page, () => release());
        above.grow(620);
        expect(above.top()).toBe(5_000);
        endPagePlaceHold(above.page);
        above.grow(700);
        expect(above.top()).toBe(5_080);
      } finally {
        above.restore();
      }
    }, 15_000);

    // Guards the end of a long review: a file above the view that draws shorter than its estimate brings the page up
    // with it (a browser never leaves a page past its end), and a second move left End 50 to 100 px short of the end.
    test.skipIf(!hasDom)('at the end of the page, a box above the viewport that shrinks moves nothing: the browser has already', async () => {
      const atEnd = await placed(-900, 150, () => 0);
      try {
        atEnd.grow(51);
        expect(atEnd.top()).toBe(5_000);
      } finally {
        atEnd.restore();
      }
    }, 15_000);

    // Guards folding from the sticky header landing the reader in an unrelated file.
    test.skipIf(!hasDom)('folded with its top above the viewport, the file comes to the top of the page; a file already in view stays', async () => {
      const fold = () => act(async () => (latestCodeViewProps.at(-1) as { onFileCollapsedChange: (path: string, collapsed: boolean) => void }).onFileCollapsedChange('a.ts', true));
      const above = await placed(-2_527, 3_163);
      try {
        await fold();
        expect(above.top()).toBe(5_000 - 2_527);
      } finally {
        above.restore();
      }
      const inView = await placed(40, 3_163);
      try {
        await fold();
        expect(inView.top()).toBe(5_000);
      } finally {
        inView.restore();
      }
    }, 15_000);
  });

  // Guards the shared chain's default (the review app, guides.show, VS Code): unchanged.
  test.skipIf(!hasDom)('with neither bare nor the opt-in the box keeps its estimate and the renderer is asked for no height', async () => {
    const guide = makeGuide({ sections: [{ title: 'Every changed file', overview: '', diffs: [{ file: 'm.sql' }] }] });
    await renderView(guide, { state: makeState({ files: [addedFile('m.sql', 5)] }) });
    expect(boxHeight('m.sql')).toBe('304px');
    expect(latestCodeViewProps.every((p) => !('onContentHeightChange' in p))).toBe(true);
  });

  // Guards the owner's choice (q-bfcf3a4a B): on the PR page the Global comment button sits on the Split | Unified
  // tab's row, not on a row of its own above it; with no tab (a phone) it keeps its own row.
  test.skipIf(!hasDom)('the Global comment button shares the first card\'s tab row; with no tab it keeps its own row', async () => {
    const guide = makeGuide({ sections: [{ title: 'Every changed file', overview: '', diffs: [{ file: 'a.ts' }] }] });
    const globalComments = { comments: [], onAdd: () => {} };
    const withTab = { ...makeState({ files: [makeFile('a.ts')] }), globalComments, renderSectionTab: (i: number) => (i === 0 ? <div data-testid="switch">Split | Unified</div> : null) };

    await renderView(guide, { bare: true, state: withTab });
    const buttons = host!.querySelectorAll('[data-guide-global-comment-add]');
    expect(buttons).toHaveLength(1);
    const row = buttons[0]!.closest('[data-guide-section-tab]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('[data-testid="switch"]')).not.toBeNull();
    expect(buttons[0]!.closest('[data-guide-section-tab-lead]')).not.toBeNull();

    // A phone: no tab, so the button stays above the content on a row of its own.
    await renderView(guide, { bare: true, state: { ...makeState({ files: [makeFile('a.ts')] }), globalComments } });
    expect(host!.querySelectorAll('[data-guide-global-comment-add]')).toHaveLength(1);
    expect(host!.querySelector('[data-guide-global-comment-add]')!.closest('[data-guide-section-tab]')).toBeNull();

    // Not bare (the review app, the Inbox's guided review): the header keeps the button, the tab keeps its row.
    await renderView(guide, { state: withTab });
    expect(host!.querySelector('[data-guide-global-comment-add]')!.closest('[data-guide-section-tab]')).toBeNull();
    expect(host!.querySelector('[data-guide-section-tab-lead]')).toBeNull();
  });

  // Guards the PR review's strip: its controls leave the files' column, and the host's element is all they need.
  test.skipIf(!hasDom)('bare with a host element, the actions are drawn there, no row above the content', async () => {
    const guide = makeGuide();
    const strip = document.createElement('div');
    document.body.appendChild(strip);
    try {
      await renderView(guide, { bare: true, actionsHost: strip, state: { ...makeState({ files: [makeFile('a.ts')] }), globalComments: { comments: [], onAdd: () => {} } } });
      expect(strip.querySelectorAll('[data-guide-global-comment-add]')).toHaveLength(1);
      expect(host!.querySelector('[data-guide-global-comment-add]')).toBeNull();
    } finally {
      strip.remove();
    }
  });
});

describe('GuideView with boxes that fit their diff (the review app)', () => {
  type Match = { id: string; filePath: string };
  type CollapseAll = { collapsed: boolean; token: number };
  const frames = (count: number) =>
    act(async () => {
      for (let i = 0; i < count; i++) await new Promise((done) => requestAnimationFrame(done));
    });

  /** A host whose reveal, search match and Collapse all change as the app's do; `renderer` stands in for the diff. */
  async function renderHost(files: DiffFile[], renderer: GuideHostValue<Record<string, unknown>>['DiffRenderer'] = FakeDiffRenderer as never) {
    const guide = makeGuide({ sections: [{ title: 'Core', overview: '', diffs: files.map((file) => ({ file: file.path })) }] });
    const controls: { match: (match: Match) => void; reveal: (path: string) => void; collapseAll: (next: CollapseAll) => void } = {
      match: () => {},
      reveal: () => {},
      collapseAll: () => {},
    };
    function Host() {
      const [revealFile, setRevealFile] = React.useState<{ path: string; token: number } | null>(null);
      const [match, setMatch] = React.useState<Match | null>(null);
      const [collapseAll, setCollapseAll] = React.useState<CollapseAll | undefined>(undefined);
      const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
      const onRevealFile = React.useCallback((path: string) => setRevealFile((was) => ({ path, token: (was?.token ?? 0) + 1 })), []);
      controls.match = setMatch;
      controls.reveal = onRevealFile;
      controls.collapseAll = setCollapseAll;
      const value = {
        ...makeState({ files, allFilesActiveSearchMatch: match }),
        DiffRenderer: renderer,
        revealFile,
        onRevealFile,
        ...(collapseAll ? { collapseAll } : {}),
      };
      return (
        <GuideHostProvider value={value}>
          <GuideView guide={guide} reviewed={guide.reviewed} onToggleReviewed={() => {}} focusedFile={focusedFile} onFocusFile={setFocusedFile} fitFileHeights />
        </GuideHostProvider>
      );
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(<Host />);
    });
    return controls;
  }

  // Guards a search jump in the review app (#4588): the page jumping to the file's top as well as the renderer moving
  // it to the matched line left the reader at the top with the rows drawn for the match.
  test.skipIf(!hasDom)('a search match in a drawn file leaves the page to the renderer; any other reveal still jumps to the file', async () => {
    const jumps: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      jumps.push(this.getAttribute('data-guide-file-shell') ?? this.tagName);
    };
    try {
      const app = await renderHost([makeFile('a.ts'), makeFile('b.ts')]);
      await act(async () => app.match({ id: 'b.ts:addition:1:0:0', filePath: 'b.ts' }));
      await frames(3);
      expect(jumps).toEqual([]);
      const toB = [...latestCodeViewProps].reverse().find((props) => (props.files as DiffFile[])[0]?.path === 'b.ts');
      expect(toB?.isActive).toBe(true);
      expect(toB?.fileScrollTarget).toEqual({ filePath: 'b.ts', token: 1 });

      await act(async () => app.reveal('b.ts'));
      await frames(3);
      expect(jumps).toEqual(['b.ts']);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  // Guards Expand all putting the reader back (#4588): the folded renderer's reports had left each box the folded
  // height, so the page came back short and the place was lost.
  test.skipIf(!hasDom)('Expand all gives each box its open height back before the renderer measures again', async () => {
    const measuredOpen = new Set<string>();
    // Reports its height once when open (as a real renderer does when its layout changes), and the header's when folded.
    function ReportingRenderer(props: Record<string, unknown>) {
      const path = (props.files as DiffFile[])[0]?.path ?? '';
      React.useEffect(() => {
        const report = props.onContentHeightChange as ((height: number) => void) | undefined;
        if (props.mountCollapsed) report?.(33);
        else if (!measuredOpen.has(path)) {
          measuredOpen.add(path);
          report?.(5_000);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div data-testid="file-code-view" data-file={path} />;
    }
    const app = await renderHost([addedFile('a.ts', 5), addedFile('b.ts', 5)], ReportingRenderer as never);
    expect(boxHeight('b.ts')).toBe('5018px');
    await act(async () => app.collapseAll({ collapsed: true, token: 1 }));
    expect(boxHeight('b.ts')).toBe('51px');
    await act(async () => app.collapseAll({ collapsed: false, token: 2 }));
    expect(boxHeight('b.ts')).toBe('5018px');
  });
});
