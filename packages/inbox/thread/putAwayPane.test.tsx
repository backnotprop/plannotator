/** The real ThreadPane with put-away messages (putAway.ts): a landing on one draws it, Fold all leaves none behind. DOM-gated: DOM_TESTS=1. */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { browser, layOutByHand, leaveAlone, onUndo, pass, readAtEnd, w } from './putAway.fixtures';

layOutByHand();
const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const PROJECT: InboxProject = { id: 'prj_1', key: 'shop-abcdef', name: 'shop', root: '/work/shop', created_at: '2026-11-08T09:00:00.000Z' };
const IDS = Array.from({ length: 220 }, (_, i) => `m${i}`);

function longThread(): InboxThread {
  const messages: InboxMessageWire[] = IDS.map((id, i) => ({
    id, project_id: PROJECT.id, thread_id: 'm0', reply_to: i === 0 ? null : 'm0',
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null },
    subject: i === 0 ? 'Checkout' : null, body: `Step ${i}: a little further on.`,
    created_at: new Date(Date.UTC(2026, 10, 8, 10, i)).toISOString(), resolved_at: null, idempotency_key: null, wakes: true, seq: 10 + i,
  }));
  return { thread_id: 'm0', project: PROJECT, subject: 'Checkout', thread_name: 'checkout', resolved_at: null, messages };
}

async function pane() {
  const fetched = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => Response.json(String(input).includes('/attachments') ? { serverSession: 's', attachments: [], annotations: [] } : { serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] })) as typeof fetch;
  onUndo(() => void (globalThis.fetch = fetched));
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  const style = document.createElement('style');
  style.textContent = '.ib-pbody { overflow-y: auto; }';
  document.body.append(style, host);
  const root = createRoot(host);
  onUndo(() => act(() => root.unmount()));
  const t = longThread();
  const draw = (landing: string | null) => act(async () => root.render(
    <ThreadPane thread={t} sent={null} lookSeq={null as unknown as number} phone={false} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}}
      landing={landing ? { messageId: landing, terms: [], questionKey: null } : null} onLanded={() => {}} />,
  ));
  await draw(null);
  return { draw, host };
}
const article = (i: number) => document.querySelector<HTMLElement>(`[data-message-article="m${i}"]`)!;
const away = () => document.querySelectorAll('[data-put-away]').length;

test.skipIf(!hasDom)('a landing on a put-away message draws it and its words', async () => {
  const { draw } = await pane();
  w.adopt(document.querySelector<HTMLElement>('.ib-pbody')!);
  await readAtEnd();
  await leaveAlone();
  expect(away()).toBeGreaterThan(20);
  expect(article(5).querySelector('[data-put-away]')).not.toBeNull();
  await draw('m5');
  await pass(200);
  expect(article(5).querySelector('[data-put-away]')).toBeNull();
  expect(article(5).querySelector('.ib-msg')!.textContent).toContain('Step 5');
}, 30_000);

test.skipIf(!hasDom)('Fold all with messages put away leaves folded lines, none put away or held at a height', async () => {
  const { host } = await pane();
  w.adopt(document.querySelector<HTMLElement>('.ib-pbody')!);
  await readAtEnd();
  await leaveAlone();
  expect(away()).toBeGreaterThan(20);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-expand-all]')!.click());
  await pass(1000);
  expect(away()).toBe(0);
  expect(document.querySelectorAll('[data-folded]').length).toBeGreaterThan(50);
  expect(article(5).style.height).toBe('');
}, 30_000);

test.skipIf(!hasDom)('Safari puts nothing away', async () => {
  browser('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15');
  await pane();
  w.adopt(document.querySelector<HTMLElement>('.ib-pbody')!);
  await readAtEnd();
  await leaveAlone();
  expect(away()).toBe(0);
}, 30_000);
