/**
 * The Decision viewer of a question's things to look at (decisions/DecisionLook.tsx): its keys and focus (Escape,
 * Close, Next and Previous, the phone order) and what it shows for each kind of thing (a file from an earlier message,
 * one it cannot show, one not attached, Markdown, a log, a page).
 *
 * What regresses if this fails: Escape closes the dialog instead of the viewer, focus is lost to the page, the phone
 * draws the viewer under the card, or a thing shows wrongly (its source as text, a dead button, the wrong words).
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt. Fixtures: questionLooks.fixtures.tsx.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxAttachment, InboxDecision, InboxMessageWire } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { att, cleanup, decision, hasDom, ID, message, mount, ROOT, rows, unmountNow } from './questionLooks.fixtures';

const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');
const { INBOX_FILE_SOURCE } = (hasDom ? await import('./fileSource') : {}) as typeof import('./fileSource');
const { InboxApiError } = (hasDom ? await import('./apiError') : {}) as typeof import('./apiError');
import { expectFocusOn } from '../../tests/helpers/focus';

afterEach(cleanup);

/** A question of its own (body, files, thread) in Decision mode, with what the dialog's Escape and the file source see. */
function lookCard(lines: string[], opts: { files?: InboxAttachment[]; earlier?: InboxAttachment[]; view?: (file: InboxAttachment) => { text: string; html: string | null }; frame?: () => Promise<string | null> } = {}) {
  const body = [':::question', 'Which retry policy for the uploader?', ...lines, '', '- [ ] A · Fixed', '- [ ] B · Back off', ':::'].join('\n');
  const key = parseInboxQuestionBlocks(body)[0]!.key;
  const own = { ...message, body, attachments: opts.files ?? [] } as InboxMessageWire;
  const earlierMessage = { ...message, id: 'msg_01K7YYYYYYYYYYYYYYYYYYYYYY', body: 'Earlier notes.', attachments: opts.earlier ?? [] } as InboxMessageWire;
  const fieldOpenRef: { current: (() => boolean) | null } = { current: null };
  const tucked: (string | undefined)[] = [];
  const source = {
    ...INBOX_FILE_SOURCE,
    view: async (file: InboxAttachment) => ({ serverSession: 's', attachment: null as never, version: 'sent', ...(opts.view?.(file) ?? { text: '', html: null }) }),
    pageFrameUrl: opts.frame ?? (async () => '/pages/page.html'),
  };
  const el = mount(
    <DecisionCard
      decision={{ ...decision, id: `${ID}/${key}`, question: { ...decision.question, key } } as InboxDecision}
      body={{ message: own, projectRoot: ROOT, repo: null, answers: new Map(), footerFor: () => null, threadMessages: [earlierMessage, own] }}
      stamp={null}
      onPick={() => {}}
      onAction={() => {}}
      onOpenThread={(fileId) => tucked.push(fileId)}
      onOpenMessage={() => {}}
      onOpenFileRef={() => {}}
      onImage={() => {}}
      onPicture={() => {}}
      onOptionSet={() => {}}
      onTryPrototype={() => {}}
      fieldOpenRef={fieldOpenRef}
    />,
    source as typeof INBOX_FILE_SOURCE,
  );
  return { el, fieldOpenRef, tucked };
}
const frame = () => act(async () => void (await new Promise((done) => requestAnimationFrame(() => done(null)))));
const lookViewer = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-decision-look]');
const LOG_AND_NOTES = [att('att_log', 'logs/upload-errors.log', 'text'), att('att_notes', 'notes.md', 'markdown')];
const TWO = ['Shows: [upload-errors.log](logs/upload-errors.log) — 212 timeouts', 'Shows: [notes.md](notes.md) — the plan'];

describe.skipIf(!hasDom)('the Decision viewer: keys and focus', () => {
  test('Escape closes the viewer first and puts focus back on its row; the next Escape is the dialog\'s', async () => {
    const { el, fieldOpenRef } = lookCard(TWO, { files: LOG_AND_NOTES });
    act(() => rows(el)[1]!.click());
    expect(lookViewer(el)).not.toBeNull();
    let used = false;
    act(() => void (used = fieldOpenRef.current!()));
    expect(used).toBe(true);
    expect(lookViewer(el)).toBeNull();
    await frame();
    expectFocusOn(rows(el)[1], 'the row that opened it');
    // Nothing open now: Escape is the dialog's (it closes Decision mode, as before).
    expect(fieldOpenRef.current!()).toBe(false);
  });

  test('opening puts focus on Close; stepping to an end moves focus to the other arrow, never the page', async () => {
    const { el } = lookCard(TWO, { files: LOG_AND_NOTES });
    act(() => rows(el)[1]!.click());
    expectFocusOn(lookViewer(el)!.querySelector('[data-decision-look-close]'), 'Close');
    const prev = lookViewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!;
    prev.focus();
    act(() => prev.click());
    expect(lookViewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!.disabled).toBe(true);
    expectFocusOn(lookViewer(el)!.querySelector('[data-decision-look-next]'), 'Next');
  });

  test('on a phone the viewer comes before the card in the page, as it is drawn above it', () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    try {
      const { el } = lookCard(TWO, { files: LOG_AND_NOTES });
      act(() => rows(el)[0]!.click());
      const article = el.querySelector('article')!;
      const order = [...article.children].map((child) => (child.hasAttribute('data-decision-look') ? 'viewer' : child.classList.contains('ib-dm-main') ? 'card' : null)).filter(Boolean);
      expect(order).toEqual(['viewer', 'card']);
    } finally {
      window.matchMedia = real;
    }
  });
});

describe.skipIf(!hasDom)('the Decision viewer: what it shows', () => {
  test('a file an earlier message of the thread sent opens in the viewer', async () => {
    const { el, tucked } = lookCard(['Shows: [earlier.md](docs/earlier.md) — from yesterday', 'Shows: [upload-errors.log](logs/upload-errors.log)'], {
      files: LOG_AND_NOTES,
      earlier: [att('att_earlier', 'docs/earlier.md', 'markdown')],
      view: (file) => ({ text: file.id === 'att_earlier' ? '# Earlier plan\n\nRetry twice.' : '', html: null }),
    });
    await act(async () => rows(el)[0]!.click());
    expect(lookViewer(el)?.querySelector('.ib-dm-look-doc')?.textContent).toContain('Earlier plan');
    expect(lookViewer(el)?.textContent).not.toContain('Not attached');
    expect(tucked).toEqual([]);
  });

  test('a thing the viewer cannot show opens as its link did: the dialog tucks away and the thread opens it', () => {
    const { el, tucked } = lookCard(['Shows: [spec.pdf](docs/spec.pdf) — page 4', 'Shows: [upload-errors.log](logs/upload-errors.log)'], {
      files: [att('att_pdf', 'docs/spec.pdf', 'pdf'), ...LOG_AND_NOTES],
    });
    act(() => rows(el)[0]!.click());
    expect(lookViewer(el)).toBeNull();
    expect(tucked).toEqual(['att_pdf']);
  });

  test('a thing not attached, stepped to: the viewer says so and offers no button that opens nothing', () => {
    const { el, tucked } = lookCard(['Shows: [the shots folder](shots/) — every frame','Shows: [upload-errors.log](logs/upload-errors.log)'], { files: LOG_AND_NOTES });
    expect(rows(el)[0]!.hasAttribute('data-question-look-unavailable')).toBe(true);
    act(() => rows(el)[1]!.click());
    act(() => lookViewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!.click());
    expect(lookViewer(el)!.querySelector('[data-decision-look-count]')!.textContent).toBe('1 of 2');
    expect(lookViewer(el)!.querySelector('[data-look-unavailable]')?.textContent).toBe('Not attached to this message');
    expect(lookViewer(el)!.querySelector('.ib-dm-look-body button')).toBeNull();
    expect(tucked).toEqual([]);
  });

  test('a Markdown file reads as a document; a log as text', async () => {
    const { el } = lookCard(TWO, { files: LOG_AND_NOTES, view: (file) => ({ text: file.kind === 'markdown' ? '# The plan\n\nBack off up to 5 minutes.' : 'give-up after 6 s', html: null }) });
    await act(async () => rows(el)[1]!.click());
    expect(lookViewer(el)!.querySelector('.ib-dm-look-doc h1, .ib-dm-look-doc h2, .ib-dm-look-doc [data-block-type="heading"]')?.textContent ?? lookViewer(el)!.querySelector('.ib-dm-look-doc')?.textContent).toContain('The plan');
    expect(lookViewer(el)!.querySelector('pre')).toBeNull();
    await act(async () => rows(el)[0]!.click());
    expect(lookViewer(el)!.querySelector('pre.ib-dm-look-text')?.textContent).toBe('give-up after 6 s');
  });

  test('a .mmd and a .dot file open as diagrams, not as their source', async () => {
    const files = [att('att_mmd', 'docs/queue.mmd', 'mermaid'), att('att_dot', 'docs/queue.dot', 'graphviz')];
    const lines = ['Shows: [queue.mmd](docs/queue.mmd)', 'Shows: [queue.dot](docs/queue.dot)'];
    const { el } = lookCard(lines, { files, view: (file) => ({ text: file.kind === 'mermaid' ? 'graph TD\n  A-->B' : 'digraph { a -> b }', html: null }) });
    for (const [row, kind] of ['mermaid', 'graphviz'].entries()) {
      await act(async () => rows(el)[row]!.click());
      const drawn = () => lookViewer(el)!.querySelector(`[data-diagram-block="${kind}"]`);
      for (let i = 0; i < 100 && !drawn(); i++) await act(async () => void (await new Promise((done) => setTimeout(done, 10))));
      expect(drawn()).not.toBeNull();
      expect(lookViewer(el)!.querySelector('pre.ib-dm-look-text')).toBeNull();
    }
  });

  test('a page opens in the page viewer the thread uses (never its source as text); too large, the pane\'s words', async () => {
    const page = [att('att_page', 'mock/upload.html', 'html'), ...LOG_AND_NOTES];
    const lines = ['Shows: [upload.html](mock/upload.html) — the new sheet', 'Shows: [upload-errors.log](logs/upload-errors.log)'];
    const { el } = lookCard(lines, { files: page, view: (file) => ({ text: '<h1>Upload</h1>', html: file.kind === 'html' ? '<h1>Upload</h1>' : null }) });
    await act(async () => rows(el)[0]!.click());
    expect(lookViewer(el)!.querySelector('[data-look-page]')).not.toBeNull();
    expect(lookViewer(el)!.querySelector('pre')).toBeNull();
    unmountNow();
    const big = lookCard(lines, {
      files: page,
      view: () => ({ text: '<h1>Upload</h1>', html: '<h1>Upload</h1>' }),
      frame: async () => {
        throw new InboxApiError(413, 'page_too_large', 'too large');
      },
    });
    await act(async () => rows(big.el)[0]!.click());
    for (let i = 0; i < 5 && !lookViewer(big.el)!.querySelector('[data-look-too-large]'); i++) await act(async () => void (await new Promise((done) => setTimeout(done, 10))));
    expect(lookViewer(big.el)!.querySelector('[data-look-too-large]')).not.toBeNull();
    expect(lookViewer(big.el)!.querySelector('pre')).toBeNull();
  });
});
