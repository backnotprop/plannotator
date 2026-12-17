/**
 * The face beside the title and the messages' faces (thread/soleFace.ts, thread/TitleFace.tsx): the real thread pane,
 * a fetch stand-in, no Inbox started.
 *
 * What this catches: a one-agent thread still drawing a small face on its messages (open or folded) or the person's
 * reply arrow; a thread with two agents losing the faces that say who wrote; a second agent joining an open thread
 * taking away or adding the first one's faces under the reader; a face beside the title without the words a screen
 * reader says.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
  Element.prototype.animate = function () {
    return { currentTime: 0, playbackRate: 1, finished: Promise.resolve(), playState: 'running', play() {}, pause() {}, cancel() {}, finish() {} } as unknown as Animation;
  } as typeof Element.prototype.animate;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-01T10:00:00.000Z' };
const T = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_a', name: null };
const CODEX = { kind: 'agent' as const, host: 'codex', session: 'ses_codex', name: null };
const YOU = { kind: 'person' as const };
let n = 0;
const message = (author: InboxMessageWire['author'], minute: number): InboxMessageWire => {
  const id = n === 0 ? T : `msg_01M4H7AAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;
  n += 1;
  return { id, project_id: PROJECT.id, thread_id: T, reply_to: id === T ? null : T, author, subject: id === T ? 'harbor 0.29.3 rollout plan' : null, body: `Note ${minute}.`, created_at: `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`, resolved_at: null, idempotency_key: null, wakes: true };
};
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: T, project: PROJECT, subject: 'harbor 0.29.3 rollout plan', thread_name: 'Release batch', resolved_at: null, messages });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  n = 0;
  realFetch = globalThis.fetch;
  window.localStorage.clear();
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname.endsWith('/draft')) return json({ draft: null });
    if (url.pathname.includes('/attachments')) return json({ serverSession: 's', attachments: [], annotations: [] });
    if (url.pathname.includes('/taggable')) return json({ serverSession: 's', owner: null, sessions: [] });
    if (url.pathname.includes('/sessions')) return json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return json({});
  }) as typeof fetch;
});
afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  globalThis.fetch = realFetch;
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => await new Promise((done) => setTimeout(done, 0)));
};
const pane = (thread: InboxThread) => (
  <div className="pn-inbox">
    <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
  </div>
);
async function render(thread: InboxThread) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(pane(thread)));
  await settle();
}

/** Each message's head, open or folded: its name, and whether it draws a mark (a face, the arrow) or an empty box. */
const heads = () =>
  [...document.querySelectorAll<HTMLElement>('[data-message-article] .ib-fline')].map((line) => {
    const mark = line.querySelector(':scope > .ib-mk, :scope > .ib-a11y-skip > .ib-mk')!;
    return [line.querySelector('.ib-fl-nm')?.textContent, mark.hasAttribute('data-face-off') ? 'none' : 'mark'] as const;
  });
const titleFace = () => document.querySelector('.ib-phead [data-title-face]');

test.skipIf(!hasDom)('one agent: its face beside the title, none on its messages, and no arrow on the person\'s', async () => {
  await render(threadOf([message(CLAUDE, 1), message(YOU, 2), message(CLAUDE, 3)]));
  expect(heads()).toEqual([['Claude Code', 'none'], ['You', 'none'], ['Claude Code', 'none']]);
  expect(titleFace()?.querySelector('.ib-mk')).not.toBeNull();
  expect(titleFace()?.querySelector('.ib-sr')?.textContent).toStartWith('Claude Code');
});

test.skipIf(!hasDom)('two agents: every message keeps the face that says who wrote it', async () => {
  await render(threadOf([message(CLAUDE, 1), message(CODEX, 2), message(YOU, 3), message(CLAUDE, 4)]));
  expect(heads()).toEqual([['Claude Code', 'mark'], ['Codex', 'mark'], ['You', 'mark'], ['Claude Code', 'mark']]);
  expect(titleFace()).not.toBeNull();
});

test.skipIf(!hasDom)('a second agent joining an open thread: the first one\'s messages stay as they were, the newcomer\'s draws its face; the next opening shows every face', async () => {
  const first = [message(CLAUDE, 1), message(YOU, 2), message(CLAUDE, 3)];
  await render(threadOf(first));
  const joined = [...first, message(CODEX, 4)];
  await render(threadOf(joined));
  expect(heads()).toEqual([['Claude Code', 'none'], ['You', 'none'], ['Claude Code', 'none'], ['Codex', 'mark']]);
  act(() => root!.unmount());
  root = createRoot(host!);
  await render(threadOf(joined));
  expect(heads().map(([, mark]) => mark)).toEqual(['mark', 'mark', 'mark', 'mark']);
});

test.skipIf(!hasDom)("the title's face is the agent the thread belongs to and stays it as others write", async () => {
  const first = [message(CLAUDE, 1), message(YOU, 2)];
  await render(threadOf(first));
  const said = () => titleFace()?.querySelector('.ib-sr')?.textContent ?? '';
  expect(said()).toStartWith('Claude Code');
  await render(threadOf([...first, message(CODEX, 3)]));
  expect(said()).toStartWith('Claude Code');
  // A thread the person started: the agent its first words went to, before and after another agent writes.
  n = 0;
  const asked = { ...message(YOU, 1), to: { host: 'codex', session: 'ses_codex' } };
  await render(threadOf([asked]));
  expect(said()).toStartWith('Codex');
  await render(threadOf([asked, message(CLAUDE, 2)]));
  expect(said()).toStartWith('Codex');
});
