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
