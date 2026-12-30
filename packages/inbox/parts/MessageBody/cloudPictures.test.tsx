/**
 * A paired cloud agent's message that names a picture by a path it did not send: nothing on this computer is read
 * for it, so the window draws no `<img>` and asks for nothing; the picture's alt text shows as plain text in its
 * place (nothing when it has none). A picture the cloud agent sent as content still draws, and a local agent's
 * picture by path draws as before.
 *
 * What regresses if this fails: a cloud agent's message shows a broken-picture placeholder and asks the Inbox for
 * a file it will always refuse, each time the message is viewed.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { resetImageSrcResolver, setImageSrcResolver } from '@plannotator/ui/components/ImageThumbnail';
import { inboxImageSrcResolver } from '../../images';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('./MessageBody') : { MessageBody: null }) as typeof import('./MessageBody');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
let asked: string[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  asked = [];
  resetImageSrcResolver();
});

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const CLOUD = { kind: 'agent', host: 'claude-code', session: 'cloud.0123456789ab', name: 'harbor' };
const LOCAL = { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' };

const BODY = [
  'Here is how it looks now.',
  '',
  '![The chart](/tmp/fern-api/chart.png)',
  '',
  '![](shots/blank.png)',
  '',
  '<p><img src="/tmp/fern-api/table.png" alt="The table"></p>',
  '',
  '![Sent along](sent.png)',
].join('\n');

const SENT = { id: 'att_01K7ZZZZZZZZZZZZZZZZZZZZZZ', ref: 'sent.png', name: 'sent.png', path: '/data/blobs/abc', kind: 'image', size: 10, sent_sha256: 'abc', width: 40, height: 30 };

async function renderMessage(author: object, body = BODY) {
  setImageSrcResolver(inboxImageSrcResolver);
  globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    return Promise.resolve(new Response('', { status: 404 }));
  }) as typeof fetch;
  const message = {
    id: ID,
    thread_id: ID,
    project_id: 'prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    author,
    body,
    attachments: [],
    inline_images: [SENT],
    questions: [],
    created_at: '2026-11-30T10:00:00.000Z',
  } as unknown as InboxMessageWire;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<MessageBody message={message} projectRoot="/work/widgets" onOpenAttachment={() => {}} readOnly answers={new Map()} onPick={() => {}} footerFor={() => null} />);
  });
  return host;
}

const imageSrcs = (el: HTMLElement) => [...el.querySelectorAll('img')].map((img) => decodeURIComponent(img.getAttribute('src') ?? ''));

test.skipIf(!hasDom)('a cloud agent\'s picture named by a path: no img, no request, its alt text as plain text', async () => {
  const el = await renderMessage(CLOUD);
  const srcs = imageSrcs(el);
  expect(srcs.some((src) => src.includes('chart.png') || src.includes('blank.png') || src.includes('table.png'))).toBe(false);
  expect(asked.filter((url) => /chart|blank|table/.test(decodeURIComponent(url)))).toEqual([]);
  expect(el.textContent).toContain('The chart');
  expect(el.textContent).toContain('The table');
  // Plain text: no placeholder chip (the test page loads no picture, so only the sent one's shows), and nothing names the path.
  expect([...el.querySelectorAll('[data-image-unavailable]')].map((chip) => chip.textContent).filter((words) => !words?.startsWith('Sent along'))).toEqual([]);
  expect(el.textContent).not.toContain('/tmp/fern-api');
  expect(el.textContent).not.toContain('blank.png');
});

test.skipIf(!hasDom)('a picture the cloud agent sent as content still draws', async () => {
  const el = await renderMessage(CLOUD);
  expect(imageSrcs(el).filter((src) => src.includes('path=sent.png'))).toHaveLength(1);
  expect(el.querySelector('img[data-image-src="sent.png"]')).not.toBeNull();
});

const QUESTION = [
  ':::question',
  'Which drawer should ship?',
  '',
  'Shows: ![](/tmp/fern-api/shows.png)',
  '',
  '- [ ] ![](/tmp/fern-api/a.png) Drawer Alpha',
  '- [ ] ![](/tmp/fern-api/b.png) Drawer Beta',
  ':::',
].join('\n');

test.skipIf(!hasDom)('a question card\'s pictures with no alt text: the Shows line never draws the path, a choice\'s label shows once', async () => {
  const el = await renderMessage(CLOUD, QUESTION);
  const fieldset = el.querySelector('fieldset[data-question-key]')!;
  expect(fieldset.querySelector('img')).toBeNull();
  expect(fieldset.textContent).not.toContain('/tmp/fern-api');
  expect(fieldset.textContent!.split('Drawer Alpha')).toHaveLength(2);
  expect(fieldset.textContent!.split('Drawer Beta')).toHaveLength(2);
});

const showsQuestion = (shows: string) => [':::question', 'Which drawer should ship?', '', `Shows: ${shows}`, '', '- [ ] Alpha', '- [ ] Beta', ':::'].join('\n');

test.skipIf(!hasDom)('a cloud agent\'s Shows picture with no alt text: no Shows label at all', async () => {
  const el = await renderMessage(CLOUD, showsQuestion('![](/tmp/fern-api/shows.png)'));
  expect(el.querySelector('[data-question-shows]')).toBeNull();
  expect(el.querySelector('fieldset[data-question-key]')!.textContent).not.toContain('Shows');
});

test.skipIf(!hasDom)('a cloud agent\'s Shows picture with alt text: the Shows label and its words', async () => {
  const el = await renderMessage(CLOUD, showsQuestion('![The drawer today](/tmp/fern-api/shows.png)'));
  const row = el.querySelector('[data-question-shows]');
  expect(row).not.toBeNull();
  expect(row!.textContent).toBe('ShowsThe drawer today');
  expect(row!.querySelector('img')).toBeNull();
});

test.skipIf(!hasDom)('a sent Shows picture draws as itself, never the held placeholder', async () => {
  const el = await renderMessage(CLOUD, showsQuestion('![Sent along](sent.png)'));
  // Above the choices; the test page cannot load the picture, so it may have fallen back to its row under "Based on".
  const row = el.querySelector('[data-question-seen], [data-question-group="based-on"] [data-question-look="picture"]');
  expect(row).not.toBeNull();
  expect(row!.textContent).toBe('Sent along');
  // Never the held placeholder (the test page cannot load the picture itself, so it may show its tile).
  expect(row!.querySelector('[data-image-unavailable]')).toBeNull();
});

test.skipIf(!hasDom)('a cloud agent\'s Before/After pictures with no alt text say "Picture", not an empty tile', async () => {
  const body = [':::question', 'Ship the new toolbar?', '', 'Before: ![](/tmp/fern-api/before.png)', 'After: ![](/tmp/fern-api/after.png)', '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');
  const el = await renderMessage(CLOUD, body);
  const tiles = [...el.querySelectorAll('.qc-pic-missing')].map((tile) => tile.textContent);
  expect(tiles).toEqual(['Picture', 'Picture']);
  expect(el.textContent).not.toContain('/tmp/fern-api');
});

test.skipIf(!hasDom)('a local agent\'s pictures by path draw as before', async () => {
  const el = await renderMessage(LOCAL);
  const srcs = imageSrcs(el);
  expect(srcs.some((src) => src.includes('path=/tmp/fern-api/chart.png'))).toBe(true);
  expect(srcs.some((src) => src.includes('path=shots/blank.png'))).toBe(true);
  expect(srcs.some((src) => src.includes('path=/tmp/fern-api/table.png'))).toBe(true);
  expect(srcs.some((src) => src.includes('path=sent.png'))).toBe(true);
});
