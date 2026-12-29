/**
 * New agents picked in the reply box keep their start on every way a reply leaves: written while another is sending,
 * after a refused Send, and in a box opened again meanwhile. What regresses if this fails: "@New Codex" goes as plain
 * words and no agent starts, with nothing said. DOM-gated (DOM_TESTS=1), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { standingReplyDraftTags } from '@plannotator/core/inbox-reply-draft';
import { setWriteIdleForTests } from './apiWrite';
import { adoptSwarmOn } from './swarm/swarmOn';
import { LIMIT, THREAD, ThreadPane, busy, hasDom, inbox, leave, mount, pressSend, replyPosts, settle, startInbox, state, stopInbox, stored, threadNow, until } from './sendAlwaysEnds.fixtures';

const realInterval = globalThis.setInterval;
let agents: { agent: string; name: string }[];
let sent: { words: string; starts?: { label: string }[]; swarm?: true; tags?: { session: string }[] }[];
let made: number;
let hold: Promise<void> | null;
let tags: unknown;

beforeEach(() => {
  startInbox();
  if (!hasDom) return;
  inbox.draftNow = null;
  // A held Send outlasts the fixture's short limit.
  setWriteIdleForTests(null);
  agents = [{ agent: 'codex', name: 'Codex' }];
  sent = [];
  made = 0;
  hold = null;
  tags = [];
  // The launch block is read again every 30 s.
  globalThis.setInterval = ((run: () => void, ms?: number) => realInterval(run, ms === 30_000 ? 40 : ms)) as typeof setInterval;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]!;
    const post = init?.method === 'POST';
    if (path.endsWith('/reply') && post) {
      sent.push(JSON.parse(String(init!.body)));
      if (hold) await hold;
    }
    if (path.endsWith('/taggable')) return Response.json({ serverSession: 's', owner: { host: 'claude-code', session: 'ses_a' }, sessions: [{ session: 'ses_a', host: 'claude-code', kind: 'live', name: null, project: { id: 'prj_1', name: 'harbor', root: '/work/harbor' }, started_at: null, last_at: '2026-11-27T10:02:00.000Z', busy: false, idle_since: null, taggable: true, owner: true, wrote_thread: true }, { session: 'ses_pi', host: 'pi', kind: 'live', name: null, project: { id: 'prj_1', name: 'harbor', root: '/work/harbor' }, started_at: null, last_at: '2026-11-27T10:02:00.000Z', busy: false, idle_since: null, taggable: true, wakes: true }] });
    if (path.endsWith('/swarm/start')) made += 1;
    if (path.endsWith('/draft') && post) tags = JSON.parse(String(init!.body)).tags ?? tags;
    const answer = await inner(input, init);
    if (path.endsWith('/draft')) {
      const read = (await answer.json()) as { draft: { body: string } | null };
      const standing = standingReplyDraftTags(read.draft?.body ?? '', tags);
      return Response.json({ ...read, draft: read.draft && { ...read.draft, ...(standing.length ? { tags: standing } : {}) } }, { status: answer.status });
    }
    if (!path.endsWith('/api/inbox/sessions')) return answer;
    return Response.json({ ...((await answer.json()) as object), launch: { agents, projects: [{ id: 'prj_1', name: 'harbor', root: '/work/harbor', exists: true }] } });
  }) as typeof fetch;
});
afterEach(async () => {
  globalThis.setInterval = realInterval;
  await stopInbox();
});

const field = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
async function write(el: HTMLElement, words: string) {
  await act(async () => {
    const box = field(el);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.setSelectionRange(words.length, words.length);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }));
  });
  await settle(2);
}
/** Types `before`, picks New Codex, and writes on. */
async function pick(el: HTMLElement, before: string) {
  await write(el, `${before} @new cod`);
  await until(() => !!document.querySelector('[data-tag-option="new:codex:1"]'), 3000);
  await act(async () => void field(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await settle(2);
  expect(field(el).value).toBe(`${before} @New Codex `);
  await write(el, `${before} @New Codex write the notes.`);
}
async function openBox() {
  const el = await mount();
  if (!field(el)) {
    const reply = [...el.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => /^(Reply|Draft|Edit draft)$/.test(b.textContent?.trim() ?? ''))!;
    act(() => reply.click());
    await until(() => !!field(el), 3000);
  }
  return el;
}
/** Reply pressed while a Send is out: the box shows again, empty. */
async function replyAgain(el: HTMLElement) {
  await settle(2);
  act(() => [...el.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!.click());
  await settle(2);
}
const labels = (at: number) => sent[at]?.starts?.map((s) => s.label) ?? null;

test.skipIf(!hasDom)('written while another reply is sending, it starts its agent, also when the list lost it meanwhile', async () => {
  const el = await openBox();
  await write(el, 'First.');
  let release = () => {};
  hold = new Promise((done) => (release = done));
  await pressSend(el);
  await replyAgain(el);
  await pick(el, 'Then');
  agents = [];
  await settle(6, 40);
  await pressSend(el);
  hold = null;
  release();
  await until(() => sent.length === 2, LIMIT * 8);
  expect([sent[1]?.words, labels(1)]).toEqual(['Then @New Codex write the notes.', ['New Codex']]);
});

test.skipIf(!hasDom)('one written while another was sending, and sent after that one went, starts its agent', async () => {
  const el = await openBox();
  await write(el, 'First.');
  let release = () => {};
  hold = new Promise((done) => (release = done));
  await pressSend(el);
  await replyAgain(el);
  await pick(el, 'Then');
  hold = null;
  release();
  await until(() => stored.size === 1 && !busy(el), LIMIT * 8);
  await settle(6);
  await pressSend(el);
  await until(() => sent.length === 2, LIMIT * 8);
  expect([sent[1]?.words, labels(1)]).toEqual(['Then @New Codex write the notes.', ['New Codex']]);
});

for (const reopened of [false, true])
  test.skipIf(!hasDom)(`a refused Send keeps its start for the next one${reopened ? ', in a box opened again while it was out' : ''}`, async () => {
    let el = await openBox();
    await pick(el, 'Please');
    await settle(6, 150);
    let release = () => {};
    hold = new Promise((done) => (release = done));
    inbox.replyMode = 'refuse-4xx';
    await pressSend(el);
    await until(() => sent.length === 1, LIMIT * 8);
    if (reopened) {
      leave();
      el = await mount();
    }
    hold = null;
    release();
    await until(() => state(el).sendable && state(el).words === 'Please @New Codex write the notes.', LIMIT * 8);
    await settle(6, 40);
    inbox.replyMode = 'ok';
    await pressSend(el);
    await until(() => sent.length === 2, LIMIT * 8);
    expect([labels(0), sent[1]?.words, labels(1)]).toEqual([['New Codex'], 'Please @New Codex write the notes.', ['New Codex']]);
    expect(replyPosts.length).toBe(2);
  });

test.skipIf(!hasDom)('a refused Send whose box was opened for the next words meanwhile keeps its start', async () => {
  const el = await openBox();
  await pick(el, 'Please');
  let release = () => {};
  hold = new Promise((done) => (release = done));
  inbox.replyMode = 'refuse-4xx';
  await pressSend(el);
  await replyAgain(el);
  expect(field(el).value).toBe('');
  hold = null;
  release();
  await until(() => state(el).sendable && state(el).words === 'Please @New Codex write the notes.', LIMIT * 8);
  await settle(4);
  inbox.replyMode = 'ok';
  await pressSend(el);
  await until(() => sent.length === 2, LIMIT * 8);
  expect([sent[1]?.words, labels(1)]).toEqual(['Please @New Codex write the notes.', ['New Codex']]);
});

test.skipIf(!hasDom)('Send makes a swarm only while the line under the box says so: not once an asked agent took the offer away', async () => {
  adoptSwarmOn(true);
  try {
    const el = await openBox();
    const offer = () => document.querySelector<HTMLButtonElement>('[data-tag-make-swarm]');
    await pick(el, 'Please');
    act(() => offer()!.click());
    expect(offer()!.dataset.tagMakeSwarm).toBe('on');
    await write(el, `${field(el).value} @pi`);
    await until(() => !!document.querySelector('[data-tag-option="ses_pi"]'), 3000);
    await act(async () => void document.querySelector('[data-tag-option="ses_pi"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    await act(async () => void document.querySelector<HTMLElement>('[data-tag-option="ses_pi"]')?.click());
    await until(() => !!document.querySelector('[data-tag-mode="ask"]'), 3000);
    expect(offer()).toBeNull();
    await pressSend(el);
    await until(() => sent.length === 1, LIMIT * 8);
    await settle(6);
    expect([labels(0), sent[0]!.tags?.map((t) => t.session), sent[0]!.swarm ?? null, made]).toEqual([['New Codex'], ['ses_pi'], null, 0]);

    await replyAgain(el);
    await pick(el, 'Then');
    if (offer()!.dataset.tagMakeSwarm === 'off') act(() => offer()!.click());
    await pressSend(el);
    await until(() => sent.length === 2, LIMIT * 8);
    expect([labels(1), sent[1]!.swarm]).toEqual([['New Codex'], true]);
  } finally {
    adoptSwarmOn(false);
  }
});

test.skipIf(!hasDom)('a reply taken back brings its start back into the box, and the next Send starts it', async () => {
  const words = 'Please @New Codex write the notes.';
  stored.set('k1', { id: 'msg_01M7SA0000000000000000011', key: 'k1', words });
  const now = threadNow(false, 1);
  const reply = now.messages.at(-1)!;
  const child = { ...reply, id: 'msg_01M7SA0000000000000000012', idempotency_key: 'k1:start:1', started_with: { reply: reply.id, label: 'New Codex', id: 'new:codex:1' }, to: { host: 'codex', session: 'launch:l1' } };
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/take-back')) return inner(input, init);
    inbox.draftNow = words;
    tags = [{ session: 'new:codex:1', label: 'New Codex' }];
    return Response.json({ message: reply, compose: null, draft: { v: 1, thread_id: THREAD, body: words, created_at: '2026-11-27T10:05:00.000Z', updated_at: '2026-11-27T10:05:00.000Z', tags } });
  }) as typeof fetch;
  const pane = (messages: typeof now.messages) => (
    <div className="pn-inbox">
      <ThreadPane thread={{ ...now, messages }} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone />
    </div>
  );
  const el = await mount();
  act(() => inbox.root!.render(pane([...now.messages, child])));
  await settle(4);
  await act(async () => el.querySelector<HTMLButtonElement>('[data-take-back]')!.click());
  act(() => inbox.root!.render(pane(now.messages.slice(0, -1))));
  await until(() => state(el).words === words && state(el).sendable, 3000);
  await settle(6, 40);
  await pressSend(el);
  await until(() => sent.length === 1, LIMIT * 8);
  expect([sent[0]?.words, labels(0)]).toEqual([words, ['New Codex']]);
});
