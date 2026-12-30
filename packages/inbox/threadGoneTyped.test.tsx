/**
 * A thread deleted elsewhere while it is open, half a reply in its box: nothing can be sent or taken back any more, so
 * neither Reply nor Take back is offered, and the typed words stay on screen to read and copy. DOM-gated (DOM_TESTS=1).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const M1 = 'msg_01KHELDPANESTATUS00000001';
const REPLY = 'msg_01KHELDPANESTATUS00000002';

const thread: InboxThread = {
  thread_id: M1, project: PROJECT, subject: 'Harbor client', thread_name: null, resolved_at: null,
  messages: [
    { id: M1, project_id: PROJECT.id, thread_id: M1, reply_to: null, author: AGENT, subject: 'Harbor client', body: 'Moved the retry. Anything else?', created_at: '2026-11-20T10:15:00.000Z', resolved_at: null, idempotency_key: null, wakes: true },
    { id: REPLY, project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: 'Yes: also bump the version.', created_at: '2026-11-20T10:20:00.000Z', resolved_at: null, idempotency_key: 'k0' },
  ],
};

let root: Root | null = null;
let savedFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});
afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
  globalThis.fetch = savedFetch;
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const pane = (gone: boolean) => (
  <ThreadPane thread={thread} gone={gone} sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
);
const buttons = (words: RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((one) => words.test(one.textContent ?? '') && !one.closest('[hidden]'));

test.skipIf(!hasDom)('deleted elsewhere with half a reply typed: no Reply, no Take back, the words stay to read', async () => {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(pane(false));
  });
  await settle();
  expect(buttons(/^Take back$/).length).toBe(1);
  await act(async () => buttons(/^Reply$/)[0]!.click());
  await settle();
  const area = document.querySelector<HTMLTextAreaElement>('.ib-pfoot textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(area, 'Also rename the harbor');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await act(async () => root!.render(pane(true)));
  await settle();
  expect(buttons(/^Take back$/)).toHaveLength(0);
  expect(buttons(/^(Reply|Send)$/)).toHaveLength(0);
  expect(document.querySelector('[data-gone-words]')?.textContent).toContain('Also rename the harbor');
});
