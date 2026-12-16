/**
 * Shared fixtures for the Inbox's things-to-look-at tests (questionLooks.test.tsx, questionLooksViewer.test.tsx): a
 * question with four `Shows:` lines, its message and files, its Decision mode entry, and one mounted root at a time.
 * Each test file calls `afterEach(cleanup)`.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachment, InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';

export const hasDom = typeof document !== 'undefined';
const { InboxFileSourceProvider, INBOX_FILE_SOURCE } = (hasDom ? await import('./fileSource') : {}) as typeof import('./fileSource');

export const ROOT = '/work/harbor';
export const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
export const BODY = [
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

export const att = (id: string, path: string, kind: string): InboxAttachment =>
  ({ id, name: path.split('/').pop()!, path: `${ROOT}/${path}`, kind, size: 100, sent_sha256: 'abc', sent_at: '2026-12-08T10:00:00.000Z', sent_mtime: '2026-12-08T10:00:00.000Z' }) as unknown as InboxAttachment;
const FILES = [att('att_png', 'shots/failed-upload.png', 'image'), att('att_mp4', 'shots/hotel-wifi.mp4', 'video'), att('att_log', 'logs/upload-errors.log', 'text'), att('att_notes', 'notes.md', 'markdown')];

export const message = {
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

export const decision = {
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

/** Unmounts what a test drew and puts `fetch` back. */
export function cleanup(): void {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
}

type FileSource = typeof import('./fileSource').INBOX_FILE_SOURCE;

/** Mounts `node` inside a file source (by default one whose views answer a short log line). */
export function mount(node: ReactNode, source?: FileSource): HTMLElement {
  // Nothing leaves the test: the viewers' reads answer here.
  globalThis.fetch = (() => Promise.resolve(new Response('', { status: 404 }))) as unknown as typeof fetch;
  const own = source ?? ({ ...INBOX_FILE_SOURCE, view: async () => ({ serverSession: 's', attachment: null as never, version: 'sent', text: '2026-12-01T09:40:49Z give-up harbor-tour.mp4', html: null }) } as FileSource);
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxFileSourceProvider source={own}>{node}</InboxFileSourceProvider>);
  });
  return host;
}

/** Draws `node` again in the mounted root, inside the plain file source. */
export function rerender(node: ReactNode): void {
  act(() => root!.render(<InboxFileSourceProvider source={INBOX_FILE_SOURCE}>{node}</InboxFileSourceProvider>));
}

/** Takes the mounted root away now, so a test can mount another. */
export function unmountNow(): void {
  act(() => root?.unmount());
  root = null;
  host?.remove();
}

export const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-question-look]')];
