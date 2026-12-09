/**
 * The Inbox's side of a question's things to look at (ui blocks/QuestionLooks.tsx): in a thread a row opens its file
 * beside the thread and the open one is marked; in Decision mode a row opens the viewer beside the question inside
 * the dialog (decisions/DecisionLook.tsx), which steps through the list and closes, while a file the question does not
 * list still opens as before (the dialog tucks away and the file opens beside the thread).
 *
 * What regresses if this fails: a tap opens nothing, opens the wrong file, tucks the dialog away for a listed thing,
 * steps out of the list, loses its close, or a file outside the list stops opening as it did.
 *
 * DOM-gated (DOM_TESTS=1, happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachment, InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';

const hasDom = typeof document !== 'undefined';
const { DecisionCard } = (hasDom ? await import('./decisions/DecisionCard') : {}) as typeof import('./decisions/DecisionCard');
const { MessageBody } = (hasDom ? await import('./parts/MessageBody/MessageBody') : {}) as typeof import('./parts/MessageBody/MessageBody');
const { InboxFileSourceProvider, INBOX_FILE_SOURCE } = (hasDom ? await import('./fileSource') : {}) as typeof import('./fileSource');
const { InboxApiError } = (hasDom ? await import('./apiError') : {}) as typeof import('./apiError');
const { listenVideoStart } = (hasDom ? await import('./components/videoStart') : {}) as typeof import('./components/videoStart');
import { expectFocusOn } from '../../tests/helpers/focus';

const ROOT = '/work/harbor';
const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const BODY = [
  'The uploader now resumes from the last chunk.',
  '',
  ':::question',
  'Which retry policy for the uploader?',
  'More in [the notes](notes.md).',
  'Shows: [Failed upload](shots/failed-upload.png) — Today: gives up after 6 s',
  'Shows: [Screen recording](shots/hotel-wifi.mp4) — The failing upload, at 0:42',
  'Shows: [upload-errors.log](logs/upload-errors.log) — 212 timeouts last week, none over 3 min',
  'Shows: [PR #418](https://github.com/acme/harbor/pull/418) — The resume code this builds on',
  '',
  '- [ ] A · Fixed 2 s, three tries',
  '- [ ] B · Back off up to 5 minutes',
  ':::',
].join('\n');
const KEY = parseInboxQuestionBlocks(BODY)[0]!.key;

const att = (id: string, path: string, kind: string): InboxAttachment =>
  ({ id, name: path.split('/').pop()!, path: `${ROOT}/${path}`, kind, size: 100, sent_sha256: 'abc', sent_at: '2026-12-08T10:00:00.000Z', sent_mtime: '2026-12-08T10:00:00.000Z' }) as unknown as InboxAttachment;
const FILES = [att('att_png', 'shots/failed-upload.png', 'image'), att('att_mp4', 'shots/hotel-wifi.mp4', 'video'), att('att_log', 'logs/upload-errors.log', 'text'), att('att_notes', 'notes.md', 'markdown')];

const message = {
  id: ID,
  project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
  thread_id: ID,
  reply_to: null,
  author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
  subject: 'Uploader retries',
  body: BODY,
  created_at: '2026-12-08T10:00:00.000Z',
  attachments: FILES,
  inline_images: [],
  questions: [],
} as unknown as InboxMessageWire;

const decision = {
  id: `${ID}/${KEY}`,
  question: { key: KEY, position: 0, kind: 'single', prompt: 'Which retry policy for the uploader?', context: null, choices: [], recommendation: null, suggested_text: null, stopped: null, holds_up: [], state: 'open', answer: null, revision: 0, sent_revision: 0, message_id: ID, superseded_by: null } as unknown as InboxQuestion,
  message: { id: ID, created_at: message.created_at, author: message.author, excerpt: null },
  pictures: { inline: [], attachments: [] },
  thread: { id: ID, subject: 'Uploader retries', thread_name: null, project: { id: 'prj_1', name: 'harbor' }, section: 'holding' },
  session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: true },
} as unknown as InboxDecision;

const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

function mount(node: ReactNode): HTMLElement {
  // Nothing leaves the test: the viewers' reads answer here.
  globalThis.fetch = (() => Promise.resolve(new Response('', { status: 404 }))) as unknown as typeof fetch;
  const source = { ...INBOX_FILE_SOURCE, view: async () => ({ serverSession: 's', attachment: null as never, version: 'sent', text: '2026-12-01T09:40:49Z give-up harbor-tour.mp4', html: null }) };
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxFileSourceProvider source={source}>{node}</InboxFileSourceProvider>);
  });
  return host;
}

const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-question-look]')];

describe.skipIf(!hasDom)('things to look at in a thread', () => {
  test('a tap opens that file beside the thread, and the file open there is the marked row', () => {
    const opened: string[] = [];
    const draw = (openFile: string | null) => (
      <MessageBody message={message} projectRoot={ROOT} onOpenAttachment={(a) => opened.push(a.id)} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} openFile={openFile} />
    );
    const el = mount(draw(null));
    expect(rows(el).length).toBe(4);
    act(() => rows(el)[2]!.click());
    act(() => rows(el)[0]!.click());
    expect(opened).toEqual(['att_log', 'att_png']);
    expect(el.querySelector('[data-question-looks] [aria-current]')).toBeNull();
    act(() => root!.render(<InboxFileSourceProvider source={INBOX_FILE_SOURCE}>{draw('att_log')}</InboxFileSourceProvider>));
    expect(rows(el).map((row) => row.getAttribute('aria-current'))).toEqual([null, null, 'true', null]);
  });

  test('a recording written as a picture opens its kept file in the viewer, never the picture lightbox', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const opened: string[] = [];
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={(image) => opened.push(image.id)} onOpenUncapturedImage={() => opened.push('lightbox')} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    expect(rows(el)[1]!.getAttribute('data-question-look')).toBe('recording');
    act(() => rows(el)[1]!.click());
    expect(opened).toEqual(['img_clip']);
  });

  test('a recording opens at the moment its reason names ("at 0:42"), as Decision mode opens it', () => {
    const body = BODY.replace('Shows: [Screen recording](shots/hotel-wifi.mp4)', 'Shows: ![clip](shots/clip.mp4)');
    const clip = { id: 'img_clip_at', ref: 'shots/clip.mp4', name: 'clip.mp4', kind: 'video', size: 100 };
    const seeks: number[] = [];
    const el = mount(
      <MessageBody message={{ ...message, body, inline_images: [clip] } as unknown as InboxMessageWire} projectRoot={ROOT} onOpenAttachment={() => {}} onOpenInlineImage={() => {}} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />,
    );
    act(() => rows(el)[1]!.click());
    // The film's viewer mounts after the open: it starts there.
    const stop = listenVideoStart('img_clip_at', (time) => seeks.push(time));
    // Opened again while it is open: it goes there at once.
    act(() => rows(el)[1]!.click());
    stop();
    expect(seeks).toEqual([42, 42]);
  });
});

describe.skipIf(!hasDom)('things to look at in Decision mode', () => {
  function card() {
    const tucked: (string | undefined)[] = [];
    const el = mount(
      <DecisionCard
        decision={decision}
        body={{ message, projectRoot: ROOT, repo: null, answers: new Map(), footerFor: () => null }}
        stamp={null}
        onPick={() => {}}
        onAction={() => {}}
        onOpenThread={(fileId) => tucked.push(fileId)}
        onOpenMessage={() => {}}
        onOpenFileRef={() => {}}
        onImage={() => {}}
        onOptionSet={() => {}}
        onTryPrototype={() => {}}
        fieldOpenRef={{ current: null }}
      />,
    );
    return { el, tucked };
  }
  const viewer = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-decision-look]');
  const count = (el: HTMLElement) => viewer(el)?.querySelector('[data-decision-look-count]')?.textContent;

  test('a tap opens the viewer beside the question in the dialog, with the choices still there; nothing tucks away', () => {
    const { el, tucked } = card();
    expect(viewer(el)).toBeNull();
    act(() => rows(el)[1]!.click());
    expect(viewer(el)).not.toBeNull();
    expect(viewer(el)!.getAttribute('aria-label')).toBe('Screen recording');
    expect(count(el)).toBe('2 of 4');
    expect(viewer(el)!.querySelector('video')).not.toBeNull();
    expect(viewer(el)!.querySelector('[data-look-at]')!.getAttribute('data-look-at')).toBe('42');
    expect(rows(el)[1]!.getAttribute('aria-current')).toBe('true');
    expect(el.querySelectorAll('[data-question-option]').length).toBeGreaterThan(0);
    expect(tucked).toEqual([]);
  });

  test('next and previous step within the list, and stop at its ends', async () => {
    const { el } = card();
    act(() => rows(el)[1]!.click());
    const next = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-next]')!;
    const prev = () => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-prev]')!;
    await act(async () => next().click());
    expect(count(el)).toBe('3 of 4');
    // A log reads as text.
    expect(viewer(el)!.querySelector('pre')?.textContent).toContain('give-up');
    act(() => next().click());
    expect(count(el)).toBe('4 of 4');
    expect(next().disabled).toBe(true);
    // A pull request is its link, opening as links do.
    expect(viewer(el)!.querySelector('a')!.getAttribute('href')).toBe('https://github.com/acme/harbor/pull/418');
    act(() => prev().click());
    act(() => prev().click());
    act(() => prev().click());
    expect(count(el)).toBe('1 of 4');
    expect(prev().disabled).toBe(true);
    expect(rows(el)[0]!.getAttribute('aria-current')).toBe('true');
  });

  test('close takes the viewer away and leaves the question as it was', () => {
    const { el } = card();
    act(() => rows(el)[2]!.click());
    act(() => viewer(el)!.querySelector<HTMLButtonElement>('[data-decision-look-close]')!.click());
    expect(viewer(el)).toBeNull();
    expect(el.querySelector('[data-question-looks] [aria-current]')).toBeNull();
  });

  test('a file the question does not list still opens as before: the dialog tucks away and it opens beside the thread', () => {
    const { el, tucked } = card();
    const link = [...el.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === 'the notes')!;
    act(() => link.click());
    expect(tucked).toEqual(['att_notes']);
    expect(viewer(el)).toBeNull();
  });
});

/** A question of its own (body, files, thread) in Decision mode, with what the dialog's Escape and the file source see. */
function lookCard(lines: string[], opts: { files?: InboxAttachment[]; earlier?: InboxAttachment[]; view?: (file: InboxAttachment) => { text: string; html: string | null }; frame?: () => Promise<string | null> } = {}) {
  const body = [':::question', 'Which retry policy for the uploader?', ...lines, '', '- [ ] A · Fixed', '- [ ] B · Back off', ':::'].join('\n');
  const key = parseInboxQuestionBlocks(body)[0]!.key;
  const own = { ...message, body, attachments: opts.files ?? [] } as InboxMessageWire;
  const earlierMessage = { ...message, id: 'msg_01K7YYYYYYYYYYYYYYYYYYYYYY', body: 'Earlier notes.', attachments: opts.earlier ?? [] } as InboxMessageWire;
  const fieldOpenRef: { current: (() => boolean) | null } = { current: null };
  const tucked: (string | undefined)[] = [];
  globalThis.fetch = (() => Promise.resolve(new Response('', { status: 404 }))) as unknown as typeof fetch;
  const source = {
    ...INBOX_FILE_SOURCE,
    view: async (file: InboxAttachment) => ({ serverSession: 's', attachment: null as never, version: 'sent', ...(opts.view?.(file) ?? { text: '', html: null }) }),
    pageFrameUrl: opts.frame ?? (async () => '/pages/page.html'),
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <InboxFileSourceProvider source={source as typeof INBOX_FILE_SOURCE}>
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
          onOptionSet={() => {}}
          onTryPrototype={() => {}}
          fieldOpenRef={fieldOpenRef}
        />
      </InboxFileSourceProvider>,
    );
  });
  return { el: host, fieldOpenRef, tucked };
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

  test('a page opens in the page viewer the thread uses (never its source as text); too large, the pane\'s words', async () => {
    const page = [att('att_page', 'mock/upload.html', 'html'), ...LOG_AND_NOTES];
    const lines = ['Shows: [upload.html](mock/upload.html) — the new sheet', 'Shows: [upload-errors.log](logs/upload-errors.log)'];
    const { el } = lookCard(lines, { files: page, view: (file) => ({ text: '<h1>Upload</h1>', html: file.kind === 'html' ? '<h1>Upload</h1>' : null }) });
    await act(async () => rows(el)[0]!.click());
    expect(lookViewer(el)!.querySelector('[data-look-page]')).not.toBeNull();
    expect(lookViewer(el)!.querySelector('pre')).toBeNull();
    act(() => root?.unmount());
    root = null;
    host?.remove();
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
