/**
 * PlanCleanDiffView's optional seams (`renderBlock`, `lineGutter`,
 * `foldUnchanged`, `unchangedClassName`) for code review's rendered Markdown
 * diff. Plan review passes none of them and must render exactly as before:
 * no gutter, no fold rows, and the old unchanged-block dimming.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * "Run UI seam-contract + DOM tests" step.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlanCleanDiffView, type PlanDiffBlockRenderer } from './PlanCleanDiffView';
import { PlanDiffViewer } from './PlanDiffViewer';
import { computePlanDiff } from '../../utils/planDiffEngine';
import { ImageResolverContext } from '../ImageResolverContext';
import { resetImageSrcResolver, setImageSrcResolver } from '../ImageThumbnail';
import { LocalLinkContext, LocalLinkMatchContext } from '../LocalLinkContext';

const hasDom = typeof document !== 'undefined';

const sections = (n: number) =>
  Array.from({ length: n }, (_, i) => `## Section ${i + 1}\n\nText ${i + 1}.\n`).join('\n');
const OLD = `${sections(5)}\nOld closing paragraph.\n\nGone paragraph.\n`;
const NEW = `${sections(5)}\nNew closing paragraph.\n\nAdded paragraph.\n`;

describe.if(hasDom)('PlanCleanDiffView seams (DOM)', () => {
  let roots: Root[] = [];
  let hosts: HTMLElement[] = [];

  async function render(node: React.ReactElement): Promise<HTMLElement> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    hosts.push(host);
    await act(async () => {
      root.render(node);
    });
    return host;
  }

  afterEach(async () => {
    for (const root of roots) await act(async () => root.unmount());
    for (const host of hosts) host.remove();
    roots = [];
    hosts = [];
  });

  test('without the new props: no gutter, no fold rows, the old unchanged dimming', async () => {
    const { blocks } = computePlanDiff(OLD, NEW);
    const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} />);
    expect(el.querySelector('[data-plan-diff-gutter]')).toBeNull();
    expect(el.querySelector('[data-plan-diff-fold]')).toBeNull();
    const unchanged = el.querySelector('.plan-diff-unchanged')!;
    expect(unchanged.className).toBe('plan-diff-unchanged opacity-60 hover:opacity-100 transition-opacity');
    // Every block renders directly under the list (no gutter wrappers).
    const root = el.firstElementChild!;
    expect(root.className).toBe('space-y-1');
    expect(Array.from(root.children).every((child) => !child.querySelector(':scope > [data-plan-diff-gutter]'))).toBe(true);
    expect(root.children.length).toBe(blocks.length);
    // All five sections are on screen.
    expect(el.textContent).toContain('Section 1');
    expect(el.textContent).toContain('Section 5');
  });

  test('unchanged text sits in a document block too, so Text size and Document font reach it', async () => {
    const { blocks } = computePlanDiff(OLD, NEW);
    const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} />);
    const text = Array.from(el.querySelectorAll('p, h2'));
    expect(text.some((node) => node.closest('.plan-diff-unchanged'))).toBe(true);
    for (const node of text) {
      expect(node.closest('[data-block-id], [data-diff-block-index], [data-doc-text]')).not.toBeNull();
    }
  });

  test('lineGutter labels each block with its source lines', async () => {
    const { blocks } = computePlanDiff('Intro.\n\nOld line.\n\nGone.\n', 'Intro.\n\nNew line.\n\nTail.\n\nMore.\n');
    const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} lineGutter />);
    const labels = Array.from(el.querySelectorAll('[data-plan-diff-gutter]')).map((g) =>
      Array.from(g.children).map((line) => line.textContent),
    );
    // Intro (1), modified block (new 3–7 over old 3–5): what diffLines paired.
    expect(labels[0]).toEqual(['1']);
    expect(labels.some((l) => l.some((line) => line?.startsWith('old ')))).toBe(true);
    const gutter = el.querySelector('[data-plan-diff-gutter]')!;
    expect(gutter.getAttribute('aria-hidden')).toBe('true');
    // Excluded from annotation quotes and never selectable.
    expect(gutter.classList.contains('annotation-exclude')).toBe(true);
    expect(gutter.classList.contains('select-none')).toBe(true);
  });

  test('a removed block is labelled with its old lines', async () => {
    const { blocks } = computePlanDiff('Keep.\n\nDrop me.\n', 'Keep.\n');
    const el = await render(<PlanCleanDiffView blocks={blocks} lineGutter />);
    const texts = Array.from(el.querySelectorAll('[data-plan-diff-gutter]')).map((g) => g.textContent);
    expect(texts).toContain('old 3');
  });

  test('foldUnchanged hides long unchanged runs behind a row that expands in place', async () => {
    const { blocks } = computePlanDiff(OLD, NEW);
    const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} foldUnchanged lineGutter />);
    const row = el.querySelector<HTMLButtonElement>('[data-plan-diff-fold]')!;
    expect(row).not.toBeNull();
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toContain('unchanged sections');
    expect(row.textContent).toContain('Section 1 · Section 2 · Section 3');
    expect(row.textContent).toContain('Show');
    expect(el.textContent).not.toContain('Text 1.');
    // Context next to the change stays visible.
    expect(el.textContent).toContain('Text 5.');

    await act(async () => row.click());
    expect(el.textContent).toContain('Text 1.');
    const hide = el.querySelector<HTMLButtonElement>('[data-plan-diff-fold]')!;
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    expect(hide.textContent).toMatch(/^Hide \d+ unchanged sections$/);

    await act(async () => hide.click());
    expect(el.textContent).not.toContain('Text 1.');
  });

  test('renderBlock renders every parsed block and names the side it came from', async () => {
    const { blocks } = computePlanDiff('Keep.\n\nOld text.\n', 'Keep.\n\nNew text.\n');
    const seen: { content: string; side: string }[] = [];
    const renderBlock: PlanDiffBlockRenderer = (block, _orderedIndex, side) => {
      seen.push({ content: block.content, side });
      return <p data-host-block={side}>{block.content}</p>;
    };
    const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} renderBlock={renderBlock} />);
    expect(el.querySelector('[data-host-block="old"]')?.textContent).toBe('Old text.');
    expect(el.querySelector('[data-host-block="new"]')?.textContent).toBe('Keep.');
    expect(seen).toContainEqual({ content: 'New text.', side: 'new' });
  });

  test('unchangedClassName replaces the default dimming', async () => {
    const { blocks } = computePlanDiff('Keep.\n\nA\n', 'Keep.\n\nB\n');
    const el = await render(<PlanCleanDiffView blocks={blocks} unchangedClassName="opacity-80" />);
    expect(el.querySelector('.plan-diff-unchanged')!.className).toBe('plan-diff-unchanged opacity-80');
  });

  test('a host’s image and link rules reach the diff; without them, links render as before', async () => {
    const changed = 'Intro.\n\n![shot](https://img.example/a.png) [spec](docs/spec.md) [mail](mailto:a@example.com) [site](https://example.com/)\n';
    const { blocks } = computePlanDiff('Intro.\n', changed);
    const plain = await render(<PlanCleanDiffView blocks={blocks} wordLevel={false} />);
    const plainHrefs = Array.from(plain.querySelectorAll('a[href]')).map((a) => a.getAttribute('href'));
    expect(plainHrefs).toEqual(['docs/spec.md', 'mailto:a@example.com', 'https://example.com/']);

    const ruled = await render(
      <ImageResolverContext.Provider value={(src) => ({ kind: 'unavailable', title: src })}>
        <LocalLinkMatchContext.Provider value={(href) => !/^https?:/.test(href)}>
          <LocalLinkContext.Provider value={(href) => ({ kind: 'unavailable', title: href })}>
            <PlanCleanDiffView blocks={blocks} wordLevel={false} />
          </LocalLinkContext.Provider>
        </LocalLinkMatchContext.Provider>
      </ImageResolverContext.Provider>,
    );
    expect(ruled.querySelector('img')).toBeNull();
    expect(ruled.querySelector('[data-image-unavailable]')!.textContent).toBe('shot');
    expect(Array.from(ruled.querySelectorAll('a[href]')).map((a) => a.getAttribute('href'))).toEqual(['https://example.com/']);
    expect(Array.from(ruled.querySelectorAll('[data-local-link="unavailable"]')).map((s) => s.textContent)).toEqual(['spec', 'mail']);
  });

  test('images draw through the image URL seam in both modes, a changed one as old and new images', async () => {
    setImageSrcResolver((path, base) => `/host/${base}/${path}`);
    try {
      const unchangedAndAdded = computePlanDiff('![kept](a.png)\n', '![kept](a.png)\n\n![added](b.png)\n').blocks;
      const changed = computePlanDiff('Intro.\n\n![shot](old.png)\n', 'Intro.\n\n![shot](new.png)\n').blocks;
      for (const wordLevel of [true, false]) {
        for (const blocks of [unchangedAndAdded, changed]) {
          const el = await render(<PlanCleanDiffView blocks={blocks} wordLevel={wordLevel} imageBaseDir="docs" />);
          expect(el.textContent).not.toContain('!');
          expect(el.querySelector('a')).toBeNull();
        }
      }
      const added = await render(<PlanCleanDiffView blocks={unchangedAndAdded} imageBaseDir="docs" />);
      expect(Array.from(added.querySelectorAll('img')).map((img) => img.getAttribute('src'))).toEqual(['/host/docs/a.png', '/host/docs/b.png']);
      const inline = await render(<PlanCleanDiffView blocks={changed} imageBaseDir="docs" />);
      expect(inline.querySelector('del img')!.getAttribute('src')).toBe('/host/docs/old.png');
      expect(inline.querySelector('ins img')!.getAttribute('src')).toBe('/host/docs/new.png');
      // A mark that holds only an image drops its own tint (it would draw slivers around the block image); a word mark keeps it.
      expect(inline.querySelectorAll('del.plan-diff-word-image img, ins.plan-diff-word-image img')).toHaveLength(2);
      const words = await render(<PlanCleanDiffView blocks={computePlanDiff('Ship it today.\n', 'Ship it tomorrow.\n').blocks} />);
      expect(words.querySelectorAll('ins, del').length).toBeGreaterThan(0);
      expect(words.querySelector('.plan-diff-word-image')).toBeNull();
    } finally {
      resetImageSrcResolver();
    }
  });

  test('the Rendered mode sends an unchanged mermaid fence down the diagram path; a changed one and Classic keep the source', async () => {
    const fence = (body: string) => '```mermaid\n' + body + '\n```\n';
    const { blocks, stats } = computePlanDiff(
      `${fence('flowchart LR\n  A --> B')}\nOld step.\n\n${fence('flowchart LR\n  C --> D')}`,
      `${fence('flowchart LR\n  A --> B')}\nNew step.\n\n${fence('flowchart LR\n  C --> E')}`,
    );
    const viewer = (diffMode: 'clean' | 'classic') => (
      <PlanDiffViewer diffBlocks={blocks} diffStats={stats} diffMode={diffMode} onDiffModeChange={() => {}} onPlanDiffToggle={() => {}} />
    );
    const rendered = await render(viewer('clean'));
    expect(rendered.querySelectorAll('[data-diagram-block="mermaid"]').length).toBe(1);
    expect(rendered.querySelector('.plan-diff-unchanged [data-diagram-block="mermaid"]')).not.toBeNull();
    expect(rendered.querySelector('.plan-diff-added code')!.textContent).toContain('C --> E');
    const classic = await render(viewer('classic'));
    expect(classic.querySelector('[data-diagram-block]')).toBeNull();
  });
});
