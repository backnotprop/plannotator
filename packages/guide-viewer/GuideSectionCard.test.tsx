import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GuideSection } from '@plannotator/core/guide';
import type { DiffFile } from './types';
import { GuideHostProvider, type GuideHostValue } from './host';
import { GuideViewportProvider } from './GuideViewportManager';

let codeViewProps: Record<string, unknown>[] = [];
/** Stand-in diff renderer: records the props the guide chain hands it. */
function FakeDiffRenderer(props: Record<string, unknown>) {
  codeViewProps.push(props);
  const files = props.files as DiffFile[];
  return <div data-testid="file-code-view" data-file={files[0]?.path} />;
}
import { GuideSectionCard } from './GuideSectionCard';

const hasDom = typeof document !== 'undefined';

const section: GuideSection = {
  title: 'Payment localization module',
  overview: 'Chapter overview.',
  diffs: [{ file: 'src/payments/localize.ts', summary: 'Localizes payments.' }],
};

function makeFile(path = 'src/payments/localize.ts'): DiffFile {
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
  codeViewProps = [];
  if (hasDom) document.body.innerHTML = '';
});

function renderCard(
  state: GuideHostValue<Record<string, unknown>>,
  props: Partial<React.ComponentProps<typeof GuideSectionCard>> = {},
) {
  const file = makeFile();
  return (
    <GuideHostProvider value={state}>
      <GuideViewportProvider>
        <GuideSectionCard
          section={section}
          files={[file]}
          index={0}
          total={1}
          reviewed={false}
          onToggleReviewed={() => {}}
          focusedFile={file.path}
          revealTarget={null}
          onActivate={() => {}}
          onRequestReveal={() => {}}
          {...props}
        />
      </GuideViewportProvider>
    </GuideHostProvider>
  );
}

describe('GuideSectionCard', () => {
  test.skipIf(!hasDom)('renders per-file summaries in the card and never delegates them to the renderer', async () => {
    // Windowing at scale is covered by GuideView.test.tsx; this guards only what the card owns.
    const files = Array.from({ length: 3 }, (_, index) => makeFile(`src/file-${index}.ts`));
    const summarized: GuideSection = {
      title: 'Summarized chapter',
      overview: '',
      diffs: files.map((file) => ({ file: file.path, summary: `Summary for ${file.path}` })),
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files }), { section: summarized, files, focusedFile: files[0].path }));
    });

    expect(host.querySelectorAll('[data-guide-file-shell]')).toHaveLength(3);
    expect(codeViewProps.length).toBeGreaterThan(0);
    expect(codeViewProps.every((props) => props.fileSummaries === undefined)).toBe(true);
    expect(host.textContent).toContain('Summary for src/file-0.ts');
  });

  test.skipIf(!hasDom)('a chapter marked collapsed is drawn folded; a new openToken opens it', async () => {
    const file = makeFile();
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files: [file] }), { section: { ...section, collapsed: true } }));
    });
    expect(host.querySelector('[data-guide-file-shell]')).toBeNull();

    await act(async () => {
      root!.render(renderCard(makeState({ files: [file] }), { section: { ...section, collapsed: true }, openToken: 1 }));
    });
    expect(host.querySelector('[data-guide-file-shell]')).not.toBeNull();
  });

  test.skipIf(!hasDom)('collapsed: false draws the chapter open', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files: [makeFile()] }), { section: { ...section, collapsed: false } }));
    });
    expect(host.querySelector('[data-guide-file-shell]')).not.toBeNull();
  });

  test.skipIf(!hasDom)('a reveal expands a reviewed chapter and force-targets its file CodeView', async () => {
    const file = makeFile();
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files: [file] }), { reviewed: true }));
    });
    expect(host.querySelector('[data-guide-file-shell]')).toBeNull();

    const revealTarget = { filePath: file.path, token: 1 };
    await act(async () => {
      root!.render(renderCard(makeState({ files: [file] }), { reviewed: true, revealTarget }));
    });

    expect(host.querySelector('[data-guide-file-shell]')).not.toBeNull();
    const targeted = codeViewProps.find((props) => props.fileScrollTarget != null);
    expect(targeted?.fileScrollTarget).toEqual(revealTarget);
  });

  test.skipIf(!hasDom)('keeps collapse state in the lightweight shell across CodeView renders', async () => {
    const file = makeFile();
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files: [file] })));
    });

    const latest = codeViewProps[codeViewProps.length - 1];
    await act(async () => {
      (latest.onFileCollapsedChange as (path: string, collapsed: boolean) => void)(file.path, true);
    });
    const shell = host.querySelector<HTMLElement>('[data-guide-code-view-mounted]');
    expect(shell?.style.height).toBe('49px');

    const rerendered = codeViewProps[codeViewProps.length - 1];
    expect(rerendered.mountCollapsed).toBe(true);
    expect(rerendered.defaultCollapsed).toBeUndefined();
  });

  test.skipIf(!hasDom)('keeps the one-file array stable across guide rerenders', async () => {
    const files = [makeFile()];
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files }), { files }));
    });
    const firstFileList = codeViewProps[codeViewProps.length - 1].files;

    await act(async () => {
      root!.render(renderCard(makeState({ files, viewedFiles: new Set() }), { files }));
    });

    expect(codeViewProps[codeViewProps.length - 1].files).toBe(firstFileList);
  });

  test.skipIf(!hasDom)('forwards host renderer props and enables outer scroll chaining', async () => {
    const file = makeFile();
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      // Sentinel: the chain must hand getDiffRendererProps() output to the renderer untouched.
      root.render(renderCard(makeState({ files: [file], hostSentinel: 'sentinel-42' })));
    });

    const latest = codeViewProps[codeViewProps.length - 1];
    expect(latest.hostSentinel).toBe('sentinel-42');
    expect(latest.allowScrollChaining).toBe(true);
  });

  // The host's section tab (renderSectionTab): the Inbox's Split | Unified switch on the first card.
  // A host that passes nothing (guides.show, the review app) gets the card exactly as before.
  test.skipIf(!hasDom)('draws no tab and keeps the card as it was when the host has no renderSectionTab', async () => {
    const file = makeFile();
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(makeState({ files: [file] })));
    });
    expect(host.querySelector('[data-guide-section-tab]')).toBeNull();
    expect(host.querySelector('[data-guide-section-tabbed]')).toBeNull();
    const card = host.querySelector<HTMLElement>('[data-guide-section]')!;
    expect(card.parentElement).not.toBeNull();
    expect(card.getAttribute('style')).toBeNull();
  });

  test.skipIf(!hasDom)("raises the host's control in a tab only on the cards it answers for, open or folded", async () => {
    const file = makeFile();
    const calls: number[] = [];
    const withTab = (reviewed: boolean, index: number) => {
      const state: GuideHostValue<Record<string, unknown>> = {
        ...makeState({ files: [file] }),
        renderSectionTab: (i) => {
          calls.push(i);
          return i === 0 ? <button type="button" data-host-control="">Layout</button> : null;
        },
      };
      return renderCard(state, { index, reviewed });
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(withTab(false, 0));
    });
    const tab = host.querySelector('[data-guide-section-tab]')!;
    expect(tab).not.toBeNull();
    // The host's control sits inside the tab, right above the card, whose top-right corner the tab carries.
    expect(tab.querySelector('[data-host-control]')).not.toBeNull();
    const card = host.querySelector<HTMLElement>('[data-guide-section]')!;
    expect(tab.nextElementSibling).toBe(card);
    expect(card.style.borderTopRightRadius).toBe('0px');
    expect(calls).toContain(0);

    // A folded (reviewed) first card keeps its tab, so the switch stays reachable.
    await act(async () => {
      root!.render(withTab(true, 0));
    });
    expect(host.querySelector('[data-guide-section-tab] [data-host-control]')).not.toBeNull();
    expect(host.querySelector('[data-guide-file-shell]')).toBeNull();

    // Another card, for which the host answers null: no tab, card untouched.
    await act(async () => {
      root!.render(withTab(false, 1));
    });
    expect(host.querySelector('[data-guide-section-tab]')).toBeNull();
    expect(host.querySelector<HTMLElement>('[data-guide-section]')!.getAttribute('style')).toBeNull();
    expect(calls).toContain(1);
  });
});

describe('GuideSectionCard: a chapter\'s diagram (format version 5)', () => {
  const diagram = { kind: 'mermaid' as const, source: 'flowchart LR\n  a --> b' };
  const narrative = () => host!.querySelector('[data-guide-section-narrative]')!;
  const card = () => host!.querySelector('[data-guide-section]')!;
  const header = () => host!.querySelector<HTMLButtonElement>('[data-guide-chapter-diagram] > button');
  async function mount(state: GuideHostValue<Record<string, unknown>>, props: Partial<React.ComponentProps<typeof GuideSectionCard>> = {}) {
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(renderCard(state, props));
    });
  }
  async function unmount() {
    await act(async () => root!.unmount());
    host!.remove();
    root = null;
  }
  /** A host's fold store in memory, so the test never writes the page's localStorage. */
  function memoryStore() {
    const kept = new Map<string, string>();
    return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  }

  test.skipIf(!hasDom)("is drawn by the host at the top of the chapter's code pane, above its first file, not in the chapter's text", async () => {
    const asked: Array<[string, number]> = [];
    const state = { ...makeState({ files: [makeFile()] }), diagramFoldStore: memoryStore(), renderChapterDiagram: (d: typeof diagram, index: number) => (asked.push([d.source, index]), <svg data-drawn-chapter="" />) };
    await mount(state, { section: { ...section, diagram }, index: 2, total: 3 });
    expect(asked).toEqual([[diagram.source, 2]]);
    const box = card().querySelector('[data-guide-chapter-diagram="mermaid"]');
    expect(box?.querySelector('svg[data-drawn-chapter]')).not.toBeNull();
    expect(narrative().querySelector('[data-guide-chapter-diagram]')).toBeNull();
    const firstFile = card().querySelector('[data-guide-file-shell]')!;
    expect(box!.compareDocumentPosition(firstFile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header()?.textContent).toBe('Diagram');
    expect(header()?.getAttribute('aria-expanded')).toBe('true');
  });

  test.skipIf(!hasDom)('a host that cannot draw it (no renderer, or null) shows the chapter exactly as one without a diagram', async () => {
    await mount(makeState({ files: [makeFile()] }));
    const plain = card().innerHTML;
    await unmount();
    for (const state of [makeState({ files: [makeFile()] }), { ...makeState({ files: [makeFile()] }), renderChapterDiagram: () => null }]) {
      await mount(state, { section: { ...section, diagram } });
      expect(card().innerHTML).toBe(plain);
      await unmount();
    }
  });

  test.skipIf(!hasDom)('a folded (reviewed) chapter does not draw it', async () => {
    let asked = 0;
    const state = { ...makeState({ files: [makeFile()] }), renderChapterDiagram: () => (asked++, <svg />) };
    await mount(state, { section: { ...section, diagram }, reviewed: true });
    expect(asked).toBe(0);
    expect(host!.querySelector('[data-guide-chapter-diagram]')).toBeNull();
  });

  test.skipIf(!hasDom)('its header folds it away, and it stays folded when the guide opens again; a redrawn diagram opens', async () => {
    const store = memoryStore();
    const state = { ...makeState({ files: [makeFile()] }), diagramFoldStore: store, renderChapterDiagram: () => <svg data-drawn-chapter="" /> };
    await mount(state, { section: { ...section, diagram } });
    await act(async () => header()!.click());
    expect(header()!.getAttribute('aria-expanded')).toBe('false');
    expect(card().querySelector('svg[data-drawn-chapter]')).toBeNull();
    // The files are still there under the folded header.
    expect(card().querySelector('[data-guide-file-shell]')).not.toBeNull();
    await unmount();

    await mount(state, { section: { ...section, diagram } });
    expect(header()!.getAttribute('aria-expanded')).toBe('false');
    expect(card().querySelector('svg[data-drawn-chapter]')).toBeNull();
    await unmount();

    // Another chapter, or the same one with a new drawing, is not folded by it.
    await mount(state, { section: { ...section, diagram: { ...diagram, source: 'flowchart LR\n  a --> c' } } });
    expect(card().querySelector('svg[data-drawn-chapter]')).not.toBeNull();
    await unmount();

    // Opened again, it stays open.
    await mount(state, { section: { ...section, diagram } });
    await act(async () => header()!.click());
    await unmount();
    await mount(state, { section: { ...section, diagram } });
    expect(card().querySelector('svg[data-drawn-chapter]')).not.toBeNull();
  });
});
