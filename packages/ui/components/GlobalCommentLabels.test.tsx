/**
 * A host app's words for a whole-page ("global") comment
 * (`configurePlannotatorUI({ globalCommentLabels })`), DOM-gated.
 *
 * What regresses if this fails: a place that still shows the hard-coded
 * words when a host passed its own (the card chip, the contents rail's mark
 * card and accessible name, the Viewer toolbar button's words and title, the
 * HtmlViewer button's title, the comment box's heading, aria-label and
 * placeholder in each of its looks); the contents rail and the card chip
 * using different words; an empty or blank key showing nothing instead of
 * today's words; or the option, absent, changing any DOM.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation, type Block } from '../types';

const hasDom = typeof document !== 'undefined';

// Viewer pulls in @plannotator/web-highlighter, whose UMD bundle reads `window`
// at module-eval time: load every module lazily so this file stays inert in
// the DOM-less default run.
const configureMod = hasDom ? await import('../configure') : null;
const labelsMod = hasDom ? await import('../utils/globalCommentLabels') : null;
const cardPolicyMod = hasDom ? await import('../utils/commentCardPolicy') : null;
const popoverMod = hasDom ? await import('./CommentPopover') : null;
const panelMod = hasDom ? await import('./AnnotationPanel') : null;
const annotationCardMod = hasDom ? await import('./AnnotationCard') : null;
const railMod = hasDom ? await import('./MarkdownContentsRail') : null;
const viewerMod = hasDom ? await import('./Viewer') : null;
const htmlViewerMod = hasDom ? await import('./html-viewer/HtmlViewer') : null;
const parserMod = hasDom ? await import('../utils/parser') : null;

const HOST = {
  type: 'Page',
  label: 'Page note',
  addTitle: 'Add a page note',
  placeholder: 'Write a page note…',
} as const;

const configure = (labels: import('../utils/globalCommentLabels').GlobalCommentLabels) =>
  configureMod!.configurePlannotatorUI({ globalCommentLabels: labels });

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(ui: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(ui);
  });
  await act(async () => {});
  return host;
}

async function unmount(): Promise<void> {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.replaceChildren();
}

afterEach(async () => {
  if (!hasDom) return;
  await unmount();
  labelsMod!.resetGlobalCommentLabels();
  cardPolicyMod!.resetCommentCardPolicy();
});

/** Render `ui` and return the page's HTML, unmounted again. */
async function htmlOf(ui: () => React.ReactElement): Promise<string> {
  await mount(ui());
  // HtmlViewer's link bridge carries a fresh random key per mount; it is not a word.
  const html = document.body.innerHTML.replace(/\('[0-9a-f]{32}'\)/g, "('KEY')");
  await unmount();
  return html;
}

const global = (over: Partial<Annotation> = {}): Annotation => ({
  id: 'g1',
  blockId: '',
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.GLOBAL_COMMENT,
  text: 'Looks right overall.',
  originalText: '',
  createdA: Date.now() - 120_000,
  ...over,
});

// ---------------------------------------------------------------- the comment box

function popover(props: Record<string, unknown> = {}): React.ReactElement {
  const CommentPopover = popoverMod!.CommentPopover;
  return (
    <CommentPopover
      anchorRect={new DOMRect(100, 400, 60, 20)}
      contextText=""
      isGlobal
      onSubmit={() => {}}
      onClose={() => {}}
      {...props}
    />
  );
}

const textarea = () => document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea, [data-comment-card] textarea')!;

async function expandToDialog(): Promise<void> {
  const expand = document.querySelector<HTMLButtonElement>('button[title="Expand"]');
  if (!expand) throw new Error('Expand button missing');
  await act(async () => { expand.click(); });
}

describe.if(hasDom)('global comment labels: the comment box', () => {
  test('popover: heading and placeholder are the host’s; without it, today’s', async () => {
    await mount(popover());
    expect(document.querySelector('[data-comment-popover]')!.textContent).toContain('Global Comment');
    expect(textarea().placeholder).toBe('Add a global comment...');
    await unmount();

    configure(HOST);
    await mount(popover());
    const box = document.querySelector('[data-comment-popover]')!;
    expect(box.textContent).toContain(HOST.label);
    expect(box.textContent).not.toContain('Global Comment');
    expect(textarea().placeholder).toBe(HOST.placeholder);
  });

  test('dialog: heading, aria-label and placeholder are the host’s; without it, today’s', async () => {
    await mount(popover());
    await expandToDialog();
    let dialog = document.querySelector('[role="dialog"][aria-modal="true"]')!;
    expect(dialog.getAttribute('aria-label')).toBe('Global comment');
    expect(dialog.textContent).toContain('Global Comment');
    expect(textarea().placeholder).toBe('Add a global comment...');
    await unmount();

    configure(HOST);
    await mount(popover());
    await expandToDialog();
    dialog = document.querySelector('[role="dialog"][aria-modal="true"]')!;
    expect(dialog.getAttribute('aria-label')).toBe(HOST.label);
    expect(dialog.textContent).toContain(HOST.label);
    expect(dialog.textContent).not.toContain('Global Comment');
    expect(textarea().placeholder).toBe(HOST.placeholder);
  });

  test('comment card: heading, aria-label and placeholder are the host’s; without it, today’s', async () => {
    cardPolicyMod!.setCommentCardEnabled(true);
    await mount(popover());
    let card = document.querySelector<HTMLElement>('[data-comment-card]')!;
    expect(card.getAttribute('aria-label')).toBe('Global comment');
    expect(card.querySelector('.pn-cbox-quote')!.textContent).toBe('Global comment');
    expect(textarea().placeholder).toBe('Add a global comment…');
    await unmount();

    configure(HOST);
    await mount(popover());
    card = document.querySelector<HTMLElement>('[data-comment-card]')!;
    expect(card.getAttribute('aria-label')).toBe(HOST.label);
    expect(card.querySelector('.pn-cbox-quote')!.textContent).toBe(HOST.label);
    expect(textarea().placeholder).toBe(HOST.placeholder);
  });

  test('a comment on words keeps its own words whatever the host passed', async () => {
    const onWords = () => popover({ isGlobal: false, contextText: 'selected text' });
    const before = await htmlOf(onWords);
    configure(HOST);
    expect(await htmlOf(onWords)).toBe(before);
  });

  test('absent, empty or blank keys leave every look byte-identical', async () => {
    const looks: Array<[string, () => Promise<void>]> = [
      ['popover', async () => {}],
      ['dialog', expandToDialog],
    ];
    for (const [name, open] of looks) {
      const render = async () => {
        await mount(popover());
        await open();
        const html = document.body.innerHTML;
        await unmount();
        return html;
      };
      const today = await render();
      configure({});
      expect(await render(), `${name}, {}`).toBe(today);
      configure({ type: '', label: '', addTitle: '  ', placeholder: '\n' });
      expect(await render(), `${name}, blank`).toBe(today);
      labelsMod!.resetGlobalCommentLabels();
    }
    cardPolicyMod!.setCommentCardEnabled(true);
    const today = await htmlOf(popover);
    configure({ label: ' ', placeholder: '' });
    expect(await htmlOf(popover)).toBe(today);
  });
});

// ---------------------------------------------------------------- the card chip and the contents rail

const blocks = hasDom ? parserMod!.parseMarkdownToBlocks('# Plan\n\nSome text here.\n') : [];

function panel(): React.ReactElement {
  const AnnotationPanel = panelMod!.AnnotationPanel;
  return (
    <AnnotationPanel isOpen annotations={[global()]} blocks={blocks} onSelect={() => {}} onDelete={() => {}} selectedId={null} />
  );
}

function plainCard(): React.ReactElement {
  const AnnotationCard = annotationCardMod!.AnnotationCard;
  return <AnnotationCard annotation={global()} isSelected={false} onSelect={() => {}} />;
}

/** The type word: the card header's first span. */
const chip = (scope: ParentNode) =>
  scope.querySelector('[data-annotation-id="g1"] .mb-1\\.5 > span, .mb-1\\.5 > span')!.textContent;

// The rail draws from four headings (CONTENTS_RAIL_MIN_HEADINGS).
const MARKDOWN = '# Overview\n\nA.\n\n## Planning\n\nB.\n\n### Risks\n\nC.\n\n## Review\n\nD.\n';

function mountRail(): { render: (annotations: Annotation[]) => Promise<void>; dispose: () => Promise<void> } {
  const frame = document.createElement('div');
  const viewport = document.createElement('div');
  const content = document.createElement('div');
  const target = document.createElement('div');
  content.dataset.documentReadContent = '';
  frame.append(viewport, target);
  viewport.append(content);
  document.body.append(frame);
  viewport.getBoundingClientRect = () => new DOMRect(320, 0, 800, 600);
  content.getBoundingClientRect = () => new DOMRect(320, 0, 538, 1200);
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 1200 });
  Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: () => {} });
  railMod!.buildMarkdownContentsModel(MARKDOWN).forEach((item, index) => {
    const heading = document.createElement(`h${item.level}`);
    heading.dataset.blockType = 'heading';
    heading.dataset.blockId = item.blockId;
    heading.textContent = item.label;
    heading.getBoundingClientRect = () => new DOMRect(80, 40 + index * 220, 500, 32);
    content.append(heading);
  });
  const railRoot = createRoot(target);
  const MarkdownContentsRail = railMod!.MarkdownContentsRail;
  return {
    render: async (annotations) => {
      await act(async () => {
        railRoot.render(
          <MarkdownContentsRail markdown={MARKDOWN} scrollViewport={viewport} annotations={annotations} onSelectAnnotation={() => {}} />,
        );
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
      // The closed rail draws no marks (its ticks only): open it as a person does, a click on its first tick.
      act(() => target.querySelector<HTMLButtonElement>('.pn-contents-rail-marker')!.click());
    },
    dispose: async () => {
      await act(async () => railRoot.unmount());
      frame.remove();
    },
  };
}

const railMark = () => document.querySelector<HTMLButtonElement>('.pn-contents-rail-mark[data-mark-id="g1"]')!;
const railCardType = () => document.querySelector('.pn-contents-rail-card .mb-1\\.5 > span')!.textContent;

const realRaf = hasDom ? globalThis.requestAnimationFrame : undefined;
const realCaf = hasDom ? globalThis.cancelAnimationFrame : undefined;
const realMatchMedia = hasDom ? window.matchMedia : undefined;

beforeAll(() => {
  if (!hasDom) return;
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0)) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => window.clearTimeout(handle)) as typeof cancelAnimationFrame;
  window.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.requestAnimationFrame = realRaf!;
  globalThis.cancelAnimationFrame = realCaf!;
  window.matchMedia = realMatchMedia!;
});

describe.if(hasDom)('global comment labels: the type word', () => {
  test('the panel card and AnnotationCard chip show the host’s type word; without it, "Global"', async () => {
    const panelToday = await htmlOf(panel);
    const cardToday = await htmlOf(plainCard);
    await mount(panel());
    expect(chip(host!)).toBe('Global');
    await unmount();
    await mount(plainCard());
    expect(chip(host!)).toBe('Global');
    await unmount();

    configure(HOST);
    await mount(panel());
    expect(chip(host!)).toBe(HOST.type);
    await unmount();
    await mount(plainCard());
    expect(chip(host!)).toBe(HOST.type);
    await unmount();

    configure({ type: '   ' });
    expect(await htmlOf(panel)).toBe(panelToday);
    expect(await htmlOf(plainCard)).toBe(cardToday);
  });

  test('the contents rail uses the card chip’s word: the mark’s name and its card', async () => {
    let rail = mountRail();
    await rail.render([global()]);
    expect(railMark().getAttribute('aria-label')).toBe('Global: Looks right overall.');
    act(() => railMark().focus());
    expect(railCardType()).toBe('Global');
    await rail.dispose();

    configure(HOST);
    rail = mountRail();
    await rail.render([global()]);
    expect(railMark().getAttribute('aria-label')).toBe(`${HOST.type}: Looks right overall.`);
    act(() => railMark().focus());
    const railWord = railCardType();
    expect(railWord).toBe(HOST.type);
    await rail.dispose();
    // One word in both places.
    await mount(plainCard());
    expect(chip(host!)).toBe(railWord);
    await unmount();

    configure({ type: '' });
    rail = mountRail();
    await rail.render([global()]);
    expect(railMark().getAttribute('aria-label')).toBe('Global: Looks right overall.');
    await rail.dispose();
  });
});

// ---------------------------------------------------------------- the toolbar buttons

const viewerBlocks: Block[] = [{ id: 'b1', type: 'paragraph', content: 'hello world', order: 0, startLine: 1 }];

function viewer(): React.ReactElement {
  const Viewer = viewerMod!.Viewer;
  return (
    <Viewer
      blocks={viewerBlocks}
      markdown="hello world"
      annotations={[]}
      onAddAnnotation={() => {}}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="comment"
      taterMode={false}
      disableCodePathValidation
    />
  );
}

function htmlViewer(): React.ReactElement {
  const HtmlViewer = htmlViewerMod!.HtmlViewer;
  return (
    <HtmlViewer
      rawHtml="<html><body><p>Page A</p></body></html>"
      annotations={[]}
      onAddAnnotation={() => {}}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="selection"
      inputMethod="pinpoint"
    />
  );
}

const titled = (title: string) => document.querySelector<HTMLButtonElement>(`button[title="${title}"]`);

describe.if(hasDom)('global comment labels: the toolbar buttons', () => {
  test('Viewer: the button’s title and words are the host’s, and it still hides in print', async () => {
    await mount(viewer());
    let button = titled('Add global comment')!;
    expect(button.textContent).toBe('Global comment');
    expect(button.hasAttribute('data-print-hide')).toBe(false);
    await unmount();

    configure(HOST);
    await mount(viewer());
    expect(titled('Add global comment')).toBeNull();
    button = titled(HOST.addTitle)!;
    expect(button.textContent).toBe(HOST.label);
    // print.css hides the button by today's title; with a host's title it is the mark.
    expect(button.hasAttribute('data-print-hide')).toBe(true);
    // The button opens the box with the host's heading.
    await act(async () => { button.click(); });
    expect(document.querySelector('[data-comment-popover]')!.textContent).toContain(HOST.label);
  });

  test('HtmlViewer: the button’s title is the host’s, and it still hides in print', async () => {
    await mount(htmlViewer());
    expect(titled('Add global comment')!.hasAttribute('data-print-hide')).toBe(false);
    await unmount();

    configure(HOST);
    await mount(htmlViewer());
    expect(titled('Add global comment')).toBeNull();
    const button = titled(HOST.addTitle)!;
    expect(button.hasAttribute('data-print-hide')).toBe(true);
    await act(async () => { button.click(); });
    expect(textarea().placeholder).toBe(HOST.placeholder);
  });

  test('absent, empty or blank keys leave both viewers byte-identical', async () => {
    for (const ui of [viewer, htmlViewer]) {
      const today = await htmlOf(ui);
      configure({});
      expect(await htmlOf(ui)).toBe(today);
      configure({ label: '', addTitle: ' ' });
      expect(await htmlOf(ui)).toBe(today);
      labelsMod!.resetGlobalCommentLabels();
    }
  });
});
