import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeGuideData, GuideOverviewDiagram, GuideTimelineEntry } from '@plannotator/core/guide';
import { FIXTURE_V2_OVERVIEW, FIXTURE_V1_LOCAL } from '@plannotator/core/guide-format-fixtures';
import type { DiffFile } from './types';
import { GuideHostProvider, type GuideHostValue } from './host';
import { GuideView } from './GuideView';
import { GuideViewer } from './GuideViewer';
import { renderInlineMarkdown } from './renderInlineMarkdown';

const hasDom = typeof document !== 'undefined';

let rendererProps: Record<string, unknown>[] = [];

function FakeDiffRenderer(props: Record<string, unknown>) {
  rendererProps.push(props);
  const files = props.files as DiffFile[];
  return <div data-testid="file-code-view" data-file={files[0]?.path} />;
}

function makeFile(path: string): DiffFile {
  return { path, patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`, additions: 1, deletions: 1, status: 'modified' };
}

const GUIDE: CodeGuideData = {
  title: 'Webhook backoff',
  intent: 'Retries back off.',
  overview: {
    text: 'Delivery asks [`computeBackoff`](symbol:computeBackoff) for a budget ([the call](code:src/deliver.ts#L2)). Tests are in [chapter 3](chapter:3); [a file outside](code:docs/notes.md).',
    diagram: { kind: 'mermaid', source: 'flowchart LR\n  a --> b\n  click a "code:src/deliver.ts"' },
  },
  sections: [
    { title: 'Retry budget', overview: 'Read with [the tests](chapter:3).', diffs: [{ file: 'src/deliver.ts', summary: 'Asks for a budget.' }] },
    { title: 'Backoff curve', overview: 'The curve, [its table](code:src/backoff.ts#L3-L5) and [the file](code:src/backoff.ts).', diffs: [{ file: 'src/backoff.ts', summary: 'The curve.' }] },
    { title: 'Prose only', overview: 'Context.', diffs: [] },
  ],
  reviewed: [false, false, false],
};

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  if (!hasDom) return;
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(async () => {
  rendererProps = [];
  if (root !== null) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.innerHTML = '';
});

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

function hostValue(extra: Partial<GuideHostValue<Record<string, unknown>>> = {}): GuideHostValue<Record<string, unknown>> {
  return {
    files: [makeFile('src/deliver.ts'), makeFile('src/backoff.ts')],
    DiffRenderer: FakeDiffRenderer as unknown as GuideHostValue<Record<string, unknown>>['DiffRenderer'],
    getDiffRendererProps: () => ({}),
    ...extra,
  };
}

function View({ guide, value, onFocus }: { guide: CodeGuideData; value: GuideHostValue<Record<string, unknown>>; onFocus?: (p: string) => void }) {
  const [focused, setFocused] = React.useState<string | null>(null);
  return (
    <GuideHostProvider value={value}>
      <GuideView
        guide={guide}
        reviewed={guide.reviewed}
        onToggleReviewed={() => {}}
        focusedFile={focused}
        onFocusFile={(p) => {
          setFocused(p);
          onFocus?.(p);
        }}
      />
    </GuideHostProvider>
  );
}

const overviewEl = () => host!.querySelector('[data-guide-overview]') as HTMLElement | null;
const linkButtons = () => [...overviewEl()!.querySelectorAll('button[data-guide-link]')].map((b) => b.getAttribute('data-guide-link'));

describe('guide overview (format version 2)', () => {
  test.skipIf(!hasDom)('a guide without an overview renders no overview section', async () => {
    const { overview: _o, ...plain } = GUIDE;
    await mount(<View guide={plain} value={hostValue()} />);
    expect(overviewEl()).toBeNull();
  });

  test.skipIf(!hasDom)('renders the prose above the chapters; only chapter and in-guide code links are actions', async () => {
    await mount(<View guide={GUIDE} value={hostValue()} />);
    const overview = overviewEl()!;
    expect(overview.textContent).toContain('Delivery asks computeBackoff for a budget (the call).');
    // Above the first chapter in document order.
    const firstChapter = host!.querySelector('[data-guide-section="0"]')!;
    expect(overview.compareDocumentPosition(firstChapter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(linkButtons()).toEqual(['code:src/deliver.ts#L2', 'chapter:3']);
    // A symbol and a file outside the guide stay plain text: no raw markdown, no control.
    expect(overview.textContent).not.toContain('](');
    const plain = [...overview.querySelectorAll('span[data-guide-link]')].map((s) => s.getAttribute('data-guide-link'));
    expect(plain).toEqual(['symbol:computeBackoff', 'code:docs/notes.md']);
  });

  test.skipIf(!hasDom)('a code link reveals its file at its lines; a chapter link with files reveals its first file', async () => {
    const revealed: unknown[][] = [];
    await mount(<View guide={GUIDE} value={hostValue({ onRevealFile: (...args) => revealed.push(args) })} />);
    const click = async (href: string, within: Element = overviewEl()!) => {
      const button = within.querySelector(`button[data-guide-link="${href}"]`) as HTMLButtonElement;
      await act(async () => button.click());
    };
    await click('code:src/deliver.ts#L2');
    const chapter = host!.querySelector('[data-guide-section="1"]')!;
    await click('code:src/backoff.ts#L3-L5', chapter);
    await click('code:src/backoff.ts', chapter);
    expect(revealed).toEqual([
      ['src/deliver.ts', { start: 2, end: 2 }],
      ['src/backoff.ts', { start: 3, end: 5 }],
      ['src/backoff.ts', undefined],
    ]);
    // Chapter 2 has a file: a link to it would reveal it. Chapter 3 is prose only: it scrolls to the card.
    const scrolled: string[] = [];
    const proto = (globalThis as { HTMLElement: typeof HTMLElement }).HTMLElement.prototype as HTMLElement & { scrollIntoView: unknown };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.getAttribute('data-guide-section') ?? '?');
    } as typeof proto.scrollIntoView;
    try {
      await click('chapter:3');
    } finally {
      proto.scrollIntoView = original as typeof proto.scrollIntoView;
    }
    expect(scrolled).toEqual(['2']);
  });

  test.skipIf(!hasDom)('without a host channel, a code link hands its lines to the file renderer', async () => {
    await mount(<View guide={GUIDE} value={hostValue()} />);
    const button = host!.querySelector('[data-guide-section="1"] button[data-guide-link="code:src/backoff.ts#L3-L5"]') as HTMLButtonElement;
    await act(async () => button.click());
    const targets = rendererProps.map((props) => props.fileScrollTarget).filter(Boolean);
    expect(targets.at(-1)).toEqual({ filePath: 'src/backoff.ts', token: 1, lines: { start: 3, end: 5 } });
  });

  test.skipIf(!hasDom)('chapter links work in chapter overviews too', async () => {
    await mount(<View guide={GUIDE} value={hostValue()} />);
    const inChapter = host!.querySelector('[data-guide-section="0"] button[data-guide-link="chapter:3"]');
    expect(inChapter).not.toBeNull();
  });

  test.skipIf(!hasDom)('the host draws the diagram; without one, Mermaid shows as its source', async () => {
    const asked: GuideOverviewDiagram[] = [];
    await mount(
      <View
        guide={GUIDE}
        value={hostValue({ renderOverviewDiagram: (d) => { asked.push(d); return <div data-testid="drawn">drawn</div>; } })}
      />,
    );
    expect(asked).toEqual([GUIDE.overview!.diagram!]);
    expect(host!.querySelector('[data-guide-overview-diagram="mermaid"] [data-testid="drawn"]')).not.toBeNull();
    expect(host!.querySelector('[data-guide-overview-diagram] pre')).toBeNull();

    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    await mount(<View guide={GUIDE} value={hostValue()} />);
    const pre = host!.querySelector('[data-guide-overview-diagram="mermaid"] pre');
    expect(pre?.textContent).toBe(GUIDE.overview!.diagram!.source);
  });

  test.skipIf(!hasDom)('an HTML picture is never put in the page; the viewer says it does not draw it', async () => {
    const guide: CodeGuideData = {
      ...GUIDE,
      overview: { text: 'Picture.', diagram: { kind: 'html', source: '<svg data-agent="1"><script>window.__pwned = 1</script></svg>' } },
    };
    await mount(<View guide={guide} value={hostValue({ renderOverviewDiagram: (d) => (d.kind === 'mermaid' ? <div /> : null) })} />);
    const box = host!.querySelector('[data-guide-overview-diagram="html"]')!;
    expect(box.textContent).toContain('does not draw');
    expect(host!.querySelector('[data-agent]')).toBeNull();
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
  });

  test.skipIf(!hasDom)('GuideViewer carries a version-2 snapshot overview and passes the diagram renderer through', async () => {
    let drawn = 0;
    await mount(
      <GuideViewer
        snapshot={FIXTURE_V2_OVERVIEW}
        DiffRenderer={FakeDiffRenderer as never}
        getDiffRendererProps={() => ({})}
        renderOverviewDiagram={() => { drawn += 1; return <span data-testid="drawn" />; }}
      />,
    );
    expect(overviewEl()?.textContent).toContain('The guard in refresh runs first');
    expect(drawn).toBeGreaterThan(0);
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    await mount(<GuideViewer snapshot={FIXTURE_V1_LOCAL} DiffRenderer={FakeDiffRenderer as never} getDiffRendererProps={() => ({})} />);
    expect(overviewEl()).toBeNull();
  });
});

describe('guide overview timeline (format version 6)', () => {
  // Local wall-clock times, so the day grouping holds in any time zone.
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();
  const timeline: GuideTimelineEntry[] = [
    { at: at(8, 16), kind: 'commit', title: 'fix: sync after restart', author: 'ana', sha: 'e43d8dd0123', url: 'https://github.com/o/r/commit/e43d8dd', detail: 'See [the call](code:src/deliver.ts#L2) and [the log](http://t.example/x) ![p](https://t.example/p.gif).', highlight: true },
    { at: at(8, 11), kind: 'commit', title: 'refactor: gate the scope', author: 'ana', sha: '7a91c04', highlight: true },
    { at: at(7, 10), kind: 'review', title: 'bo', sha: 'bea3cd6', verdict: 'changes_requested' },
    { at: at(4, 15), kind: 'commit', title: 'chore: bump', author: 'ana', sha: 'bea3cd6' },
  ];
  const guide: CodeGuideData = { ...GUIDE, overview: { text: 'How it fits.', timeline } };
  const timelineEl = () => overviewEl()!.querySelector('[data-guide-timeline]')!;

  test.skipIf(!hasDom)('draws the entries in the given order, grouped by local day, beside the words', async () => {
    const revealed: unknown[][] = [];
    await mount(<View guide={guide} value={hostValue({ onRevealFile: (...args) => revealed.push(args) })} />);
    await act(async () => void (await import('./GuideTimeline')));
    expect(timelineEl().querySelector('ol')!.getAttribute('aria-label')).toBeTruthy();
    const titles = [...timelineEl().querySelectorAll('[data-guide-timeline-entry]')].map((e) => e.querySelector('[data-guide-timeline-title]')!.textContent);
    expect(titles).toEqual(timeline.map((e) => e.title));
    const days = [...timelineEl().querySelectorAll('[data-guide-timeline-day]')].map((d) => d.querySelectorAll('[data-guide-timeline-entry]').length);
    expect(days).toEqual([2, 1, 1]);
    const entries = [...timelineEl().querySelectorAll('[data-guide-timeline-entry]')];
    expect(entries.map((e) => e.hasAttribute('data-highlight'))).toEqual([true, true, false, false]);
    // The highlight is named in words as well as drawn: a screen reader hears it before the title.
    expect(entries.map((e) => e.querySelector('.sr-only')?.textContent ?? null)).toEqual(['New since your last review. ', 'New since your last review. ', null, null]);
    expect(entries[2]!.getAttribute('data-guide-timeline-entry')).toBe('review');
    expect(entries[2]!.textContent).toContain('Changes requested');
    expect(entries[0]!.querySelector('time')!.getAttribute('dateTime')).toBe(timeline[0]!.at);
    const sha = entries[0]!.querySelector('a')!;
    expect(sha.textContent).toBe('e43d8dd');
    expect(sha.getAttribute('href')).toBe('https://github.com/o/r/commit/e43d8dd');
    expect(sha.getAttribute('target')).toBe('_blank');
    // A detail's web link and image show as their words: no request leaves the page for them.
    expect([...entries[0]!.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://github.com/o/r/commit/e43d8dd']);
    expect(entries[0]!.querySelector('img')).toBeNull();
    expect(entries[0]!.textContent).toContain('the log p.');
    await act(async () => (entries[0]!.querySelector('button[data-guide-link="code:src/deliver.ts#L2"]') as HTMLButtonElement).click());
    expect(revealed).toEqual([['src/deliver.ts', { start: 2, end: 2 }]]);
  });

  test.skipIf(!hasDom)('a long timeline shows the newest 8 entries until Show all', async () => {
    const long: GuideTimelineEntry[] = Array.from({ length: 11 }, (_, i) => ({ at: at(20 - i, 9), kind: 'commit', title: `commit ${i}` }));
    await mount(<View guide={{ ...GUIDE, overview: { text: 'How it fits.', timeline: long } }} value={hostValue()} />);
    await act(async () => void (await import('./GuideTimeline')));
    const titles = () => [...timelineEl().querySelectorAll('[data-guide-timeline-title]')].map((e) => e.textContent);
    const more = () => timelineEl().querySelector('button[data-guide-timeline-more]') as HTMLButtonElement;
    expect(titles()).toEqual(long.slice(0, 8).map((e) => e.title));
    expect(more().textContent).toBe('Show all 11');
    expect(more().getAttribute('aria-expanded')).toBe('false');
    await act(async () => more().click());
    expect(titles()).toEqual(long.map((e) => e.title));
    expect(more().getAttribute('aria-expanded')).toBe('true');
    await act(async () => more().click());
    expect(titles()).toHaveLength(8);
  });

  test.skipIf(!hasDom)('a timeline of 8 entries or fewer has no Show all', async () => {
    await mount(<View guide={guide} value={hostValue()} />);
    await act(async () => void (await import('./GuideTimeline')));
    expect(timelineEl().querySelector('[data-guide-timeline-more]')).toBeNull();
  });
});

describe('renderProse host hook', () => {
  const proseOf = (el: Element) => [...el.querySelectorAll('[data-prose-wrap]')].map((w) => w.getAttribute('data-prose-wrap'));

  test.skipIf(!hasDom)('wraps the overview text and each open chapter text, saying which', async () => {
    const seen: unknown[] = [];
    const renderProse: GuideHostValue['renderProse'] = (prose, where) => {
      seen.push(where);
      return <div data-prose-wrap={where.kind === 'chapter' ? `${where.index}:${where.title}` : 'overview'}>{prose}</div>;
    };
    await mount(<View guide={GUIDE} value={hostValue({ renderProse })} />);
    expect(proseOf(overviewEl()!)).toEqual(['overview']);
    expect(overviewEl()!.querySelector('[data-prose-wrap="overview"]')!.textContent).toContain('Delivery asks computeBackoff');
    expect(proseOf(host!.querySelector('[data-guide-section="0"]')!)).toEqual(['0:Retry budget']);
    expect(host!.querySelector('[data-prose-wrap="2:Prose only"]')!.textContent).toBe('Context.');
    expect(seen).toContainEqual({ kind: 'overview' });
  });

  test.skipIf(!hasDom)("the Everything else card's words are the viewer's, never handed to the host", async () => {
    const seen: unknown[] = [];
    const renderProse: GuideHostValue['renderProse'] = (prose, where) => {
      seen.push(where);
      return <div data-prose-wrap="">{prose}</div>;
    };
    const files = [makeFile('src/deliver.ts'), makeFile('src/backoff.ts'), makeFile('src/extra.ts')];
    await mount(<View guide={{ ...GUIDE, unplacedFiles: ['src/extra.ts'] }} value={hostValue({ files, renderProse })} />);
    const everythingElse = host!.querySelector(`[data-guide-section="${GUIDE.sections.length}"]`);
    expect(everythingElse?.textContent).toContain("Changed files the guide didn't place");
    expect(everythingElse!.querySelector('[data-prose-wrap]')).toBeNull();
    expect(seen).not.toContainEqual(expect.objectContaining({ index: GUIDE.sections.length }));
  });

  test.skipIf(!hasDom)('a null answer, or no hook, leaves the prose as drawn', async () => {
    await mount(<View guide={GUIDE} value={hostValue()} />);
    const without = overviewEl()!.innerHTML;
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    await mount(<View guide={GUIDE} value={hostValue({ renderProse: () => null })} />);
    expect(overviewEl()!.innerHTML).toBe(without);
  });
});

describe('renderInlineMarkdown guide links', () => {
  test('without a renderer a guide link is its label, never raw markdown', () => {
    const html = (nodes: React.ReactNode[]) => nodes.map((n) => (typeof n === 'string' ? n : 'node')).join('');
    expect(html(renderInlineMarkdown('see [x](code:a.ts) now'))).toBe('see node now');
  });

  test('a target with balanced parentheses reaches the renderer whole', () => {
    const seen: string[] = [];
    renderInlineMarkdown('open [page](code:app/(shop)/page.tsx#L3) now', { renderLink: (href) => { seen.push(href); return null; } });
    expect(seen).toEqual(['code:app/(shop)/page.tsx#L3']);
  });

  test('a renderer may decline a link (null) and it falls back to the label', () => {
    const nodes = renderInlineMarkdown('[a](chapter:1) [b](symbol:x)', { renderLink: (href, label, key) => (href === 'chapter:1' ? <b key={key}>{label}</b> : null) });
    const types = nodes.filter((n) => typeof n !== 'string').map((n) => (n as React.ReactElement).type);
    expect(types).toEqual(['b', 'span']);
  });
});
