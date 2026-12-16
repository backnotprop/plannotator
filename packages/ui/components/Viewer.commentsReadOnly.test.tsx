/**
 * `Viewer` `commentsReadOnly` (DOM_TESTS=1), through the REAL Viewer, web-highlighter and picture viewer: a host
 * whose reader may read a page and its comments but may not comment.
 *
 * Failures to catch:
 * - a way to start a comment is still offered: Comment, Delete or a label on the selection toolbar, a key typed
 *   with the toolbar up, the host's own mode (Comment, Redline) acting on a selection, the global comment, the
 *   attachments button, the picture's Region tool, an html block's pen;
 * - a card the package draws (the picture's drawer) still offers Edit or Delete;
 * - the reader loses what they may still do: the marks of existing comments, picking a comment by its mark,
 *   selecting and copying words, Copy, opening a picture large, answering a question card, ticking a checkbox;
 * - absent (or false), anything at all changes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation, type EditorMode } from '../types';
import type { HtmlEmbedHost } from './html-embed/HtmlEmbedBlock';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const gateModule = hasDom ? await import('./html-embed/loadGate') : null;

const MARKDOWN = [
  '# Release notes',
  '',
  'Paused jobs keep their slot in the queue.',
  '',
  'Cache keys are hashed per tenant.',
  '',
  '- [ ] Ship the migration',
  '',
  ':::question',
  'Which rounding rule wins?',
  '',
  '- [ ] Half up',
  '- [ ] Half even',
  ':::',
  '',
  '```ts',
  'const retries = 3;',
  '```',
  '',
  '![Job status colors](figures/status-colors.png)',
  '',
].join('\n');

/** A saved comment on words, restored from its quote. */
const WORD_COMMENT: Annotation = {
  id: 'annCache', blockId: '', startOffset: 0, endOffset: 10, type: AnnotationType.COMMENT,
  text: 'which keys?', originalText: 'Cache keys', createdA: 1,
};
/** A saved comment on part of the picture. */
const REGION_COMMENT: Annotation = {
  id: 'r1', blockId: 'b', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'the paused box should be grey',
  originalText: 'figures/status-colors.png', createdA: 2,
  imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 19, box: { x: 200, y: 200, w: 400, h: 200 }, naturalWidth: 2000, naturalHeight: 1000 },
};
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };

let root: Root | null = null;
let host: HTMLElement | null = null;
let extraRoot: Root | null = null;
let extraHost: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  if (extraRoot) await act(async () => extraRoot?.unmount());
  root = null;
  extraRoot = null;
  host?.remove();
  extraHost?.remove();
  host = null;
  extraHost = null;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

interface Mounted {
  el: HTMLElement;
  added: Annotation[];
  selected: (string | null)[];
  answers: unknown[];
  checks: unknown[][];
  handle: React.RefObject<Handle | null>;
}

interface Handle {
  applySharedAnnotations: (annotations: Annotation[]) => void;
  reopenComment: (annotation: Annotation, onMissing?: () => void) => boolean;
}

interface MountProps {
  commentsReadOnly?: boolean;
  mode?: EditorMode;
  markdown?: string;
  htmlEmbeds?: HtmlEmbedHost;
}

async function mount({ markdown = MARKDOWN, mode = 'selection', ...props }: MountProps = {}): Promise<Mounted> {
  const Viewer = viewerModule!.Viewer;
  const added: Annotation[] = [];
  const selected: (string | null)[] = [];
  const answers: unknown[] = [];
  const checks: unknown[][] = [];
  const ref = React.createRef<Handle>();
  function Host() {
    const [annotations, setAnnotations] = useState<Annotation[]>([WORD_COMMENT, REGION_COMMENT]);
    return (
      <Viewer
        ref={ref as never}
        blocks={parserModule!.parseMarkdownToBlocks(markdown)}
        markdown={markdown}
        annotations={annotations}
        onAddAnnotation={(a) => { added.push(a); setAnnotations((list) => [...list, a]); }}
        onDeleteAnnotation={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={(id) => selected.push(id)}
        selectedAnnotationId={null}
        onAnswerQuestion={(...args: unknown[]) => answers.push(args[1])}
        onToggleCheckbox={(...args: unknown[]) => checks.push(args)}
        onAddGlobalAttachment={() => {}}
        onRemoveGlobalAttachment={() => {}}
        mode={mode}
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        imageRegionComments
        {...props}
      />
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Host />);
  });
  await act(async () => { ref.current!.applySharedAnnotations([WORD_COMMENT]); });
  await settle();
  return { el: host, added, selected, answers, checks, handle: ref };
}

const article = () => document.querySelector<HTMLElement>('article')!;
const toolbarNames = () => [...document.querySelectorAll<HTMLButtonElement>('.annotation-toolbar button')].map((b) => b.getAttribute('aria-label') ?? b.title);
const globalCommentButton = () => document.querySelector('button[title="Add global comment"]');
const attachmentsButton = () => document.querySelector('button[title="Attachments"]');
const composer = () => document.querySelector('[data-comment-popover]');
const markOf = (id: string) => `[data-bind-id="${id}"], [data-highlight-id="${id}"]`;
const marked = (id: string) => [...article().querySelectorAll<HTMLElement>(markOf(id))].map((m) => m.textContent).join('');

/** Select `phrase` in the article and let the viewer hear the pointer go up. */
async function select(phrase: string): Promise<void> {
  const walker = document.createTreeWalker(article(), NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(phrase)) { node = n as Text; break; }
  const at = node!.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(node!, at);
  range.setEnd(node!, at + phrase.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => { article().dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
  await settle();
}

/** A plain click on an existing comment's mark. */
async function clickMark(id: string): Promise<void> {
  const mark = article().querySelector<HTMLElement>(markOf(id))!;
  window.getSelection()?.removeAllRanges();
  await act(async () => {
    mark.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
    mark.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
    mark.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
  await settle();
}

/** Open the large-picture view, its stage and image given a size (2000 × 1000 at 50%). */
async function openPicture(): Promise<HTMLElement> {
  const image = document.querySelector<HTMLImageElement>('article img.cursor-zoom-in')!;
  await act(async () => image.click());
  await settle();
  const stage = document.querySelector<HTMLElement>('[data-lightbox-stage]')!;
  stage.getBoundingClientRect = () => ({ ...STAGE, right: STAGE.width, bottom: STAGE.height, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const img = stage.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 2000 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1000 });
  await act(async () => { img.dispatchEvent(new Event('load')); });
  await settle();
  return document.querySelector<HTMLElement>('[data-image-lightbox]')!;
}

const named = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.title) === name) ?? null;

describe.if(hasDom)('commentsReadOnly: a reader who may not comment', () => {
  test('a selection offers Copy and nothing that comments, even with the host in Comment mode; a typed key opens nothing', async () => {
    const { added } = await mount({ commentsReadOnly: true, mode: 'comment' });
    await select('keep their slot');
    expect(composer()).toBeNull();
    expect(toolbarNames()).toEqual(['Copy', 'Cancel']);

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true, bubbles: true, cancelable: true })); });
    await settle();
    expect(composer()).toBeNull();
    expect(added).toEqual([]);
  });

  test('Redline mode deletes nothing: the selection gets the Copy toolbar', async () => {
    const { added } = await mount({ commentsReadOnly: true, mode: 'redline' });
    await select('keep their slot');
    expect(added).toEqual([]);
    expect(toolbarNames()).toEqual(['Copy', 'Cancel']);
  });

  test('an existing comment keeps its mark and a click on it picks it; nothing opens to edit it, even when the host asks', async () => {
    const { selected, added, handle } = await mount({ commentsReadOnly: true });
    expect(marked('annCache')).toBe('Cache keys');
    await clickMark('annCache');
    expect(selected).toContain('annCache');
    expect(composer()).toBeNull();
    expect(toolbarNames()).toEqual([]);

    let reopened = true;
    await act(async () => { reopened = handle.current!.reopenComment({ ...WORD_COMMENT, id: 'kept' }); });
    await settle();
    expect(reopened).toBe(false);
    expect(composer()).toBeNull();
    expect(added).toEqual([]);
  });

  test('no Global comment and no attachments; Copy stays', async () => {
    await mount({ commentsReadOnly: true });
    expect(globalCommentButton()).toBeNull();
    expect(attachmentsButton()).toBeNull();
    expect(document.querySelector('button[title="Copy plan"]')).not.toBeNull();
  });

  test('the picture opens large with its comment boxes and list, no Region tool, and its card has no Edit or Delete', async () => {
    await mount({ commentsReadOnly: true });
    const viewer = await openPicture();
    expect(viewer.querySelector('[data-region-tool]')).toBeNull();
    expect(viewer.querySelector('[data-region-box="r1"]')).not.toBeNull();
    const count = viewer.querySelector<HTMLButtonElement>('[data-region-count]')!;
    if (count.getAttribute('aria-expanded') !== 'true') {
      await act(async () => count.click());
      await settle();
    }
    const card = viewer.querySelector<HTMLElement>('[data-region-drawer] [data-annotation-id="r1"]')!;
    expect(card).not.toBeNull();
    expect(named(card, 'Edit annotation')).toBeNull();
    expect(named(card, 'Delete annotation')).toBeNull();
    await act(async () => card.click());
    await settle();
    expect(viewer.querySelector('[data-region-box="r1"]')!.hasAttribute('data-region-selected')).toBe(true);
  });

  test('a question card still answers and a checkbox still ticks, with no comment start on the page', async () => {
    const { el, answers, checks } = await mount({ commentsReadOnly: true });
    expect(globalCommentButton()).toBeNull();
    const row = [...el.querySelectorAll<HTMLElement>('[data-question-option]')].find((r) => r.textContent?.includes('Half even'))!;
    const input = row.querySelector<HTMLInputElement>('input')!;
    expect(input.disabled).toBe(false);
    await act(async () => input.click());
    await settle();
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ selected: ['Half even'] });

    const task = [...el.querySelectorAll<HTMLElement>('[data-block-id]')].find((b) => b.textContent?.includes('Ship the migration'))!;
    const box = task.querySelector<HTMLElement>('input[type="checkbox"], button[role="checkbox"], [role="checkbox"]')!;
    await act(async () => box.click());
    await settle();
    expect(checks).toHaveLength(1);
  });

  test('an html block whose host takes comments draws its page with no pen', async () => {
    gateModule!.resetEmbedGateForTests();
    const saved = (globalThis as Record<string, unknown>).IntersectionObserver;
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
    try {
      const embeds = (): HtmlEmbedHost => ({
        frameUrl: async () => '/api/inbox/embeds/0123456789abcdef0123456789abcdef',
        annotate: { frameUrl: async () => '/api/inbox/embed-pages/served', indexOf: () => 1, annotations: [], onAdd: () => true },
      });
      const markdown = ['Signups by plan:', '', '```html', '<svg><rect id="pro-3"/></svg>', '```', ''].join('\n');
      await mount({ commentsReadOnly: true, markdown, htmlEmbeds: embeds() });
      await settle(30);
      expect(document.querySelector('[data-html-embed-frame="inline"]')).not.toBeNull();
      expect(document.querySelector('[data-html-embed-annotate]')).toBeNull();
    } finally {
      (globalThis as Record<string, unknown>).IntersectionObserver = saved;
    }
  });

  test('an html block whose pen is on stops taking comments when the host turns it on', async () => {
    gateModule!.resetEmbedGateForTests();
    const saved = (globalThis as Record<string, unknown>).IntersectionObserver;
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
    try {
      const Viewer = viewerModule!.Viewer;
      const markdown = ['Signups by plan:', '', '```html', '<svg><rect id="pro-3"/></svg>', '```', ''].join('\n');
      const blocks = parserModule!.parseMarkdownToBlocks(markdown);
      const embeds: HtmlEmbedHost = {
        frameUrl: async () => '/api/inbox/embeds/0123456789abcdef0123456789abcdef',
        annotate: { frameUrl: async () => '/api/inbox/embed-pages/served', indexOf: () => 1, annotations: [], onAdd: () => true },
      };
      const draw = (commentsReadOnly: boolean) => (
        <Viewer blocks={blocks} markdown={markdown} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}}
          selectedAnnotationId={null} mode="selection" taterMode={false} disableCodePathValidation htmlEmbeds={embeds}
          commentsReadOnly={commentsReadOnly} />
      );
      host = document.createElement('div');
      document.body.appendChild(host);
      await act(async () => {
        root = createRoot(host!);
        root.render(draw(false));
      });
      await settle(30);
      await act(async () => document.querySelector<HTMLButtonElement>('[data-html-embed-annotate]')!.click());
      await settle(60);
      await settle(60);
      const frame = () => document.querySelector('[data-html-embed-annotatable]');
      expect(frame()?.getAttribute('data-html-embed-annotatable')).toBe('annotate');

      await act(async () => root!.render(draw(true)));
      await settle(30);
      expect(document.querySelector('[data-html-embed-annotate]')).toBeNull();
      // The page still shows (and its comments with it), but a press in it starts nothing.
      expect(frame()?.getAttribute('data-html-embed-annotatable')).toBe('interact');
    } finally {
      (globalThis as Record<string, unknown>).IntersectionObserver = saved;
    }
  });
});

describe.if(hasDom)('commentsReadOnly absent: every host as before', () => {
  test('false renders the same markup as no prop, with a comment marked', async () => {
    const Viewer = viewerModule!.Viewer;
    const render = async (props: { commentsReadOnly?: boolean }) => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      const r = createRoot(el);
      const ref = React.createRef<{ applySharedAnnotations: (annotations: Annotation[]) => void }>();
      await act(async () => {
        r.render(
          <Viewer
            ref={ref as never}
            blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
            markdown={MARKDOWN}
            annotations={[WORD_COMMENT, REGION_COMMENT]}
            onAddAnnotation={() => {}}
            onSelectAnnotation={() => {}}
            selectedAnnotationId={null}
            onAnswerQuestion={() => {}}
            onToggleCheckbox={() => {}}
            onAddGlobalAttachment={() => {}}
            onRemoveGlobalAttachment={() => {}}
            mode="selection"
            taterMode={false}
            stickyActions={false}
            disableCodePathValidation
            imageRegionComments
            {...props}
          />,
        );
      });
      await act(async () => { ref.current!.applySharedAnnotations([WORD_COMMENT]); });
      await settle();
      return { el, r };
    };
    const plain = await render({});
    host = plain.el;
    root = plain.r;
    const off = await render({ commentsReadOnly: false });
    extraHost = off.el;
    extraRoot = off.r;
    expect(plain.el.querySelector(markOf('annCache'))).not.toBeNull();
    // React's useId counts across roots: the ids differ by mount, nothing else may.
    const markup = (el: HTMLElement) => el.innerHTML.replace(/_r_[a-z0-9]+_/g, '_r_');
    expect(markup(off.el)).toBe(markup(plain.el));
  });

  test('without it the same selection offers Comment, and the page offers the Global comment (the fixture can fail)', async () => {
    await mount();
    expect(globalCommentButton()).not.toBeNull();
    await select('keep their slot');
    expect(toolbarNames()).toContain('Comment');
    expect(toolbarNames()).not.toContain('Copy');
  });
});
