/**
 * Who gets a reply in a swarm thread (swarm/swarmReplyPicks.ts; the owner, 2026-11-28: "just multi-select either select
 * one or multiple agents or select all"), in the real ThreadPane over a mocked fetch. What this catches:
 * - a swarm thread's reply going to anyone but exactly the agents ticked (one reply, each other agent once as a tag),
 *   or not starting on the one agent it goes to today;
 * - a row's tap closing the list, or picking that agent alone, in a swarm thread; Select all missing, not ticking every
 *   agent it can, or not going back to the one agent; the last agent unticked;
 * - the ticked agents lost when the box is drawn again from its draft;
 * - a swarm one agent grew (`swarm join --for`) with no list, or one listing a member the Inbox cannot reach;
 * - an ended agent's row behaving as a checkbox that unticks the others in an open list, or Select all keeping an ended
 *   default ticked;
 * - a chosen start row leaving a live agent's row disabled, where main's one tap makes that agent the one;
 * - any of it reaching a thread that is not a swarm, or a swarm thread while Swarm is off (main's list there);
 * - a phone's reply to several agents in a swarm thread not drawn as New message's several-agents button.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import type { TaggableSession } from '../api';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');
const { adoptSwarmOn } = (hasDom ? await import('./swarmOn') : {}) as typeof import('./swarmOn');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-28T10:00:00.000Z' };
const ROOT_ID = 'msg_01M9SWRMRPLY0000000000000A';
const PLAN_ID = 'msg_01M9SWRMRPLY0000000000000B';
const GHOST_ID = 'msg_01M9SWRMRPLY0000000000000G';

const SWARM: InboxThreadSwarm = {
  on: true,
  ghost_id: GHOST_ID,
  ghost_unread: 0,
  members: [
    { session: 'ses_claude', host: 'claude-code', name: 'Claude Code', joined: true, state: 'idle', doing: null },
    { session: 'ses_codex', host: 'codex', name: 'Codex', joined: true, state: 'idle', doing: null },
    { session: 'ses_pi', host: 'pi', name: 'Pi', joined: true, state: 'idle', doing: null },
  ],
};

/** Charlie Dunn's New message to Claude Code, Codex and Pi, and Claude Code's plan under it. */
function thread(swarm: InboxThreadSwarm | null = SWARM): InboxThread {
  const root: InboxMessageWire = {
    id: ROOT_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: null,
    author: { kind: 'person' },
    subject: 'Split the export work',
    body: 'Split the export work between you.',
    created_at: '2026-11-28T10:01:00.000Z',
    resolved_at: null,
    idempotency_key: 'c1',
    to: { host: 'claude-code', session: 'ses_claude' },
    started_by_person: true,
    tags: [
      { host: 'codex', session: 'ses_codex', wakes: true },
      { host: 'pi', session: 'ses_pi', wakes: true },
    ],
  } as InboxMessageWire;
  const plan: InboxMessageWire = {
    id: PLAN_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: ROOT_ID,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: null },
    subject: null,
    body: 'I take the exporter; Codex the tests; Pi the docs.',
    created_at: '2026-11-28T10:05:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
  return { thread_id: ROOT_ID, project: PROJECT, subject: root.subject, thread_name: null, resolved_at: null, messages: [root, plan], ...(swarm ? { swarm } : {}) } as InboxThread;
}

const live = (session: string, host: string): TaggableSession => ({
  session,
  host,
  kind: 'live',
  name: null,
  project: PROJECT,
  started_at: null,
  last_at: '2026-11-28T10:06:00.000Z',
  busy: false,
  idle_since: null,
  taggable: true,
  owner: false,
  wrote_thread: true,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let taggable: TaggableSession[] = [];
let savedDraft: Record<string, unknown> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  savedDraft = null;
  taggable = [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes(`/threads/${ROOT_ID}/swarm`)) return Response.json({ swarm: SWARM, ghost: [] });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posted.push({ path, body });
      if (path.endsWith('/draft')) return Response.json({ draft: { thread_id: ROOT_ID, body: body.body, updated_at: new Date(Date.now() + posted.length).toISOString(), ...(body.recipients ? { recipients: body.recipients } : {}) } });
      if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      return Response.json({ questions: [] });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: savedDraft });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: null, sessions: taggable });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const sessions = taggable.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: true }));
      return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, sessions });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  // The box's last save (sent as it unmounts) is answered by this test's fetch.
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  globalThis.fetch = savedFetch;
  act(() => adoptSwarmOn(false));
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await settle(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function render(shown: InboxThread, phone = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={shown} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

function remove() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

async function write(el: HTMLElement, words: string) {
  if (!el.querySelector('textarea:not([data-question-other])')) {
    const reply = [...el.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
    act(() => reply.click());
    await settle();
  }
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  return text;
}

const control = (el: HTMLElement) => el.querySelector('[data-recipient]') as HTMLButtonElement;
const chipName = (el: HTMLElement) => control(el).querySelector('.ib-rto-full')?.textContent ?? null;
const list = () => document.querySelector('[data-recipient-list]') as HTMLElement | null;
const selectAll = () => document.querySelector('[data-recipient-all] [role="checkbox"]') as HTMLElement | null;
/** A computer's row for `session`: the checkbox that ticks it. */
const pick = (session: string) => document.querySelector(`[data-recipient-pick="${session}"]`) as HTMLButtonElement;
/** Each row's session and whether it is ticked. */
const ticks = () => [...document.querySelectorAll('[data-recipient-pick]')].map((r) => [r.getAttribute('data-recipient-pick'), r.getAttribute('aria-checked')]);
const replies = () => posted.filter((p) => p.path.endsWith('/reply'));
const drafts = () => posted.filter((p) => p.path.endsWith('/draft'));
const tagSessions = (reply: { body: Record<string, unknown> }) => ((reply.body.tags as { session: string }[] | undefined) ?? []).map((t) => t.session);

async function tap(target: HTMLElement) {
  act(() => target.click());
  await settle();
}
async function openList(el: HTMLElement) {
  await tap(control(el));
}
async function send(el: HTMLElement) {
  const button = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send') as HTMLButtonElement;
  await tap(button);
  await settle();
}

test.skipIf(!hasDom)('a swarm thread starts on the one agent it goes to today; Send goes to it alone', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread());
  await write(el, 'Start with the exporter.');
  expect(chipName(el)).toBe('Claude Code');
  await openList(el);
  // "Select all" leads the list, unticked; each agent's row is a checkbox, only Claude Code's ticked.
  expect(list()!.firstElementChild?.hasAttribute('data-recipient-all')).toBe(true);
  expect(selectAll()!.textContent).toBe('Select all');
  expect(selectAll()!.getAttribute('aria-checked')).toBe('false');
  expect(ticks()).toEqual([
    ['ses_claude', 'true'],
    ['ses_codex', 'false'],
    ['ses_pi', 'false'],
  ]);
  expect(pick('ses_codex').getAttribute('role')).toBe('checkbox');
  expect(pick('ses_codex').textContent).toContain('Codex');
  await send(el);
  expect(replies().map((r) => r.path)).toEqual([`/api/inbox/messages/${PLAN_ID}/reply`]);
  expect(replies()[0]!.body.to).toBeUndefined();
  expect(tagSessions(replies()[0]!)).toEqual([]);
});

test.skipIf(!hasDom)('a second agent ticked: the list stays open, the chip says "2 agents", and one Send reaches both, each once', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread());
  await write(el, 'Codex, pair on this.');
  await openList(el);
  await tap(pick('ses_codex'));
  expect(list()).not.toBeNull();
  expect(ticks()).toEqual([
    ['ses_claude', 'true'],
    ['ses_codex', 'true'],
    ['ses_pi', 'false'],
  ]);
  expect(chipName(el)).toBe('2 agents');
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_claude ses_codex');
  await send(el);
  expect(replies().length).toBe(1);
  expect(replies()[0]!.path).toBe(`/api/inbox/messages/${PLAN_ID}/reply`);
  expect(tagSessions(replies()[0]!)).toEqual(['ses_codex']);
});

test.skipIf(!hasDom)('Select all ticks every agent and Send reaches them all; pressed again it goes back to the one agent', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread());
  await write(el, 'Everyone: stop and rebase.');
  await openList(el);
  await tap(selectAll()!);
  expect(list()).not.toBeNull();
  expect(selectAll()!.getAttribute('aria-checked')).toBe('true');
  expect(ticks().map((t) => t[1])).toEqual(['true', 'true', 'true']);
  expect(chipName(el)).toBe('3 agents');
  await tap(selectAll()!);
  expect(selectAll()!.getAttribute('aria-checked')).toBe('false');
  expect(ticks().map((t) => t[1])).toEqual(['true', 'false', 'false']);
  expect(chipName(el)).toBe('Claude Code');
  await tap(selectAll()!);
  await send(el);
  expect(replies().length).toBe(1);
  expect(tagSessions(replies()[0]!).sort()).toEqual(['ses_codex', 'ses_pi']);
});

test.skipIf(!hasDom)('ticking every agent by hand checks Select all; unticking goes back down, and the last one ticked stays ticked', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread());
  await write(el, 'Only some of you.');
  await openList(el);
  await tap(pick('ses_codex'));
  await tap(pick('ses_pi'));
  expect(selectAll()!.getAttribute('aria-checked')).toBe('true');
  await tap(pick('ses_codex'));
  await tap(pick('ses_claude'));
  // Pi alone now leads the reply.
  expect(ticks()).toEqual([
    ['ses_claude', 'false'],
    ['ses_codex', 'false'],
    ['ses_pi', 'true'],
  ]);
  expect(chipName(el)).toBe('Pi');
  // Pi is the last one ticked: its tap does nothing and the list stays open.
  await tap(pick('ses_pi'));
  expect(list()).not.toBeNull();
  expect(ticks().map((t) => t[1])).toEqual(['false', 'false', 'true']);
  await send(el);
  expect(replies().map((r) => r.body.to)).toEqual([{ host: 'pi', session: 'ses_pi' }]);
  expect(tagSessions(replies()[0]!)).toEqual([]);
});

test.skipIf(!hasDom)('the draft keeps the agents ticked: drawn again from it, the reply still goes to them', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread());
  await write(el, 'Codex and Pi, check the docs build.');
  await openList(el);
  await tap(pick('ses_codex'));
  await tap(pick('ses_pi'));
  await tap(pick('ses_claude'));
  // The draft's save (debounced) names them.
  await until(() => String(drafts().at(-1)?.body.recipients) === 'ses_codex,ses_pi', 'the draft saved with its recipients');
  expect(drafts().at(-1)!.body).toMatchObject({ body: 'Codex and Pi, check the docs build.', recipients: ['ses_codex', 'ses_pi'] });
  // A reload: the box is drawn again from the draft the server keeps.
  savedDraft = { v: 1, thread_id: ROOT_ID, body: 'Codex and Pi, check the docs build.', created_at: '2026-11-28T10:07:00.000Z', updated_at: '2026-11-28T10:07:00.000Z', recipients: ['ses_codex', 'ses_pi'] };
  remove();
  const again = await render(thread());
  await settle();
  expect(chipName(again)).toBe('2 agents');
  expect(control(again).getAttribute('data-recipient-chosen')).toBe('ses_codex ses_pi');
  await send(again);
  expect(replies().length).toBe(1);
  expect(replies()[0]!.body.to).toEqual({ host: 'codex', session: 'ses_codex' });
  expect(tagSessions(replies()[0]!)).toEqual(['ses_pi']);
});

/** Charlie Dunn's thread with Pi's own message in it, Pi written `at`. */
function piWrote(at: string): InboxThread {
  const shown = thread();
  const pi: InboxMessageWire = { ...shown.messages[1]!, id: 'msg_01M9SWRMRPLY0000000000000C', author: { kind: 'agent', host: 'pi', session: 'ses_pi', name: null }, created_at: at };
  return { ...shown, messages: [...shown.messages, pi].sort((a, b) => a.created_at.localeCompare(b.created_at)) };
}

test.skipIf(!hasDom)('an ended agent of the swarm: main\'s row, not a checkbox, left out of Select all; its tap makes it the one and closes the list, as on main', async () => {
  taggable = taggable.filter((t) => t.session !== 'ses_pi');
  act(() => adoptSwarmOn(true));
  // Pi wrote here before it ended, so a reply can still reach it.
  const el = await render(piWrote('2026-11-28T10:03:00.000Z'));
  await write(el, 'Are you still there?');
  await openList(el);
  const piName = document.querySelector('[data-recipient-row="ses_pi"] .ib-rpick-name') as HTMLButtonElement;
  expect(piName.querySelector('.ib-rpick-q')?.textContent).toBe('ended');
  // Main's row: a plain button with main's circle ("Also send to Pi", off), never a checkbox among the checkboxes.
  expect(piName.getAttribute('role')).toBeNull();
  expect(piName.hasAttribute('aria-checked')).toBe(false);
  const piTick = document.querySelector('[data-recipient-tick="ses_pi"]') as HTMLButtonElement;
  expect(piTick.getAttribute('aria-label')).toBe('Also send to Pi');
  expect(piTick.disabled).toBe(false);
  await tap(selectAll()!);
  expect(ticks()).toEqual([
    ['ses_claude', 'true'],
    ['ses_codex', 'true'],
  ]);
  expect(selectAll()!.getAttribute('aria-checked')).toBe('true');
  // Its name: Pi alone, and the list closes, so the ticks it replaced are not unticked out of sight in an open list.
  await tap(piName);
  expect(list()).toBeNull();
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_pi');
  expect(control(el).hasAttribute('data-ended')).toBe(true);
});

test.skipIf(!hasDom)('the default agent ended: Select all ticks the live ones only, and pressed again goes to the first that can take the reply', async () => {
  taggable = taggable.filter((t) => t.session !== 'ses_pi');
  act(() => adoptSwarmOn(true));
  // Pi wrote last, then ended: the reply goes to it by itself.
  const el = await render(piWrote('2026-11-28T10:06:00.000Z'));
  await write(el, 'Who is still here?');
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_pi');
  await openList(el);
  await tap(selectAll()!);
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_claude ses_codex');
  expect(document.querySelector('[data-recipient-row="ses_pi"]')!.hasAttribute('data-on')).toBe(false);
  expect(selectAll()!.getAttribute('aria-checked')).toBe('true');
  await tap(selectAll()!);
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_claude');
  await tap(selectAll()!);
  await send(el);
  expect(replies().length).toBe(1);
  expect(replies()[0]!.path).toBe(`/api/inbox/messages/${PLAN_ID}/reply`);
  expect(tagSessions(replies()[0]!)).toEqual(['ses_codex']);
});

/**
 * A swarm Claude Code grew alone: the person wrote to it only, and it brought in Codex and Pi (`swarm join --for`), who
 * talk in the ghost thread. A fourth member, its own sub-agent with no session the Inbox can reach, joined too.
 */
const GROWN: InboxThreadSwarm = {
  ...SWARM,
  members: [
    SWARM.members[0]!,
    { session: 'ses_codex', host: 'codex', name: 'Codex', for: 'Claude Code', joined: true, state: 'working', doing: null },
    { session: 'ses_pi', host: 'pi', name: 'Pi', for: 'Claude Code', joined: true, state: 'idle', doing: null },
    { session: 'ses_inner', host: 'claude-code', name: 'Bob Tully', for: 'Claude Code', joined: true, state: null, doing: null },
  ],
};
function grown(swarm: InboxThreadSwarm | null = GROWN): InboxThread {
  const shown = thread(swarm);
  const root = { ...shown.messages[0]!, tags: undefined } as InboxMessageWire;
  return { ...shown, messages: [root, shown.messages[1]!] };
}

test.skipIf(!hasDom)('a swarm one agent grew: the list offers every member the Inbox can reach, starting on that agent', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(grown());
  await write(el, 'How is the split going?');
  expect(chipName(el)).toBe('Claude Code');
  await openList(el);
  // Claude Code, and the two members with a live session; never the sub-agent with none of its own.
  expect(ticks()).toEqual([
    ['ses_claude', 'true'],
    ['ses_codex', 'false'],
    ['ses_pi', 'false'],
  ]);
  expect(document.querySelector('[data-recipient-row="ses_inner"]')).toBeNull();
  await tap(pick('ses_codex'));
  await send(el);
  expect(replies().length).toBe(1);
  expect(replies()[0]!.path).toBe(`/api/inbox/messages/${PLAN_ID}/reply`);
  expect(tagSessions(replies()[0]!)).toEqual(['ses_codex']);
});

test.skipIf(!hasDom)('a swarm one agent grew: Select all is every member it can reach, and Send reaches each once', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(grown());
  await write(el, 'Everyone: report in.');
  await openList(el);
  await tap(selectAll()!);
  expect(ticks().map((t) => t[1])).toEqual(['true', 'true', 'true']);
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_claude ses_codex ses_pi');
  await send(el);
  expect(replies().length).toBe(1);
  expect(tagSessions(replies()[0]!).sort()).toEqual(['ses_codex', 'ses_pi']);
});

test.skipIf(!hasDom)('a swarm one agent grew, its members out of reach or Swarm off: the reply box is main\'s, with no list', async () => {
  taggable = [live('ses_claude', 'claude-code')];
  act(() => adoptSwarmOn(true));
  const el = await render(grown());
  await write(el, 'Just you.');
  expect(control(el)).toBeNull();
  remove();
  taggable = [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')];
  act(() => adoptSwarmOn(false));
  const off = await render(grown());
  await write(off, 'Just you.');
  expect(control(off)).toBeNull();
  await send(off);
  expect(tagSessions(replies()[0]!)).toEqual([]);
});

test.skipIf(!hasDom)('a thread that is not a swarm, with Swarm on: main\'s list, a name picks that agent alone and closes it', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread(null));
  await write(el, 'Just Codex.');
  await openList(el);
  expect(document.querySelector('[data-recipient-all]')).toBeNull();
  expect(document.querySelector('[data-recipient-pick]')).toBeNull();
  expect(document.querySelector('[data-recipient-row="ses_codex"] .ib-rpick-name')?.getAttribute('role')).toBeNull();
  expect(document.querySelector('[data-recipient-tick="ses_codex"]')?.getAttribute('aria-label')).toBe('Also send to Codex');
  await tap(document.querySelector('[data-recipient-row="ses_codex"] .ib-rpick-name') as HTMLButtonElement);
  expect(list()).toBeNull();
  expect(chipName(el)).toBe('Codex');
});

test.skipIf(!hasDom)('a swarm thread while Swarm is off: main\'s list, no Select all, a name picks one and closes it', async () => {
  const el = await render(thread());
  await write(el, 'Just Codex.');
  await openList(el);
  expect(document.querySelector('[data-recipient-all]')).toBeNull();
  expect(document.querySelector('[data-recipient-pick]')).toBeNull();
  await tap(document.querySelector('[data-recipient-row="ses_codex"] .ib-rpick-name') as HTMLButtonElement);
  expect(list()).toBeNull();
  expect(chipName(el)).toBe('Codex');
});

test.skipIf(!hasDom)('a phone: rows tick in and out with the sheet open (a key too), and several agents show as New message\'s several-agents button', async () => {
  act(() => adoptSwarmOn(true));
  const el = await render(thread(), true);
  await write(el, 'Both of you.');
  expect(control(el).hasAttribute('data-agent-pill')).toBe(true);
  await openList(el);
  const sheetRow = (session: string) => document.querySelector(`[data-recipient-row="${session}"]`) as HTMLElement;
  const all = document.querySelector('[data-recipient-all]') as HTMLElement;
  expect(all.textContent).toContain('Select all');
  expect(all.getAttribute('aria-selected')).toBe('false');
  await tap(sheetRow('ses_codex'));
  expect(list()).not.toBeNull();
  expect(sheetRow('ses_codex').getAttribute('aria-selected')).toBe('true');
  // Space on a row ticks it too (the sheet's own key).
  act(() => {
    sheetRow('ses_pi').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(sheetRow('ses_pi').getAttribute('aria-selected')).toBe('true');
  expect((document.querySelector('[data-recipient-all]') as HTMLElement).getAttribute('aria-selected')).toBe('true');
  const button = control(el);
  expect(button.getAttribute('data-swarm-to')).toBe('3');
  expect(button.querySelector('[data-swarm-to-count]')?.textContent).toBe('3 agents');
  expect(button.getAttribute('aria-label')).toBe('Reply goes to Claude Code, Codex and Pi. Change');
  await send(el);
  expect(replies().length).toBe(1);
  expect(tagSessions(replies()[0]!).sort()).toEqual(['ses_codex', 'ses_pi']);
});

test.skipIf(!hasDom)('a phone: a swarm one agent grew has the sheet, and an ended agent\'s row is main\'s, its tap Pi alone and the sheet closed', async () => {
  taggable = taggable.filter((t) => t.session !== 'ses_pi');
  act(() => adoptSwarmOn(true));
  const shown = grown();
  const pi: InboxMessageWire = { ...shown.messages[1]!, id: 'msg_01M9SWRMRPLY0000000000000C', author: { kind: 'agent', host: 'pi', session: 'ses_pi', name: null }, created_at: '2026-11-28T10:03:00.000Z' };
  const el = await render({ ...shown, messages: [shown.messages[0]!, pi, shown.messages[1]!] }, true);
  await write(el, 'Pi?');
  await openList(el);
  const sheetRow = (session: string) => document.querySelector(`[data-recipient-row="${session}"]`) as HTMLElement;
  expect(sheetRow('ses_codex')).not.toBeNull();
  await tap(sheetRow('ses_codex'));
  expect(list()).not.toBeNull();
  // Pi's row keeps main's circle, its own "Also send to Pi" (off: it ended), not the swarm rows' silent one.
  expect(sheetRow('ses_pi').querySelector('[data-recipient-tick]')?.getAttribute('aria-label')).toBe('Also send to Pi');
  await tap(sheetRow('ses_pi'));
  await until(() => !list(), 'the sheet closed');
  expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_pi');
});

/**
 * Claude Code (the asker) and Pi ended; Codex is live; the machine can start Claude Code, so the list has a start row.
 * Its read of the sessions route answers the asker ended and carries the launch block.
 */
function askerEndedCanStart() {
  taggable = [live('ses_codex', 'codex')];
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method !== 'POST' && path.includes('/sessions')) {
      const read = (await (await base(input, init)).json()) as Record<string, unknown>;
      const asked = new URL(path, 'http://inbox.test').searchParams.get('asker');
      const launch = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: PROJECT.id, name: 'harbor', root: PROJECT.root, exists: true }] };
      return Response.json({ ...read, ...(path.startsWith('/api/inbox/sessions') ? { launch } : {}), ...(asked ? { asker: { session: asked, live: asked === 'ses_codex' } } : {}) });
    }
    return base(input, init);
  }) as typeof fetch;
}

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`${phone ? 'a phone' : 'a computer'}: the start row picked, a live agent's row still takes the reply alone with one tap, and Send goes to it once`, async () => {
    askerEndedCanStart();
    act(() => adoptSwarmOn(true));
    const el = await render(thread(), phone);
    await write(el, 'Codex, take this one.');
    await openList(el);
    await until(() => !!document.querySelector('[data-recipient-start]'), 'the start row');
    const start = document.querySelector('[data-recipient-start]') as HTMLElement;
    await tap(phone ? start : (start.querySelector('.ib-rpick-name') as HTMLElement));
    await until(() => !list() && control(el).getAttribute('data-recipient-chosen') === 'new:claude-code', 'the start row chosen');
    await openList(el);
    const codex = (phone ? document.querySelector('[data-recipient-row="ses_codex"]') : pick('ses_codex')) as HTMLElement;
    expect(phone ? codex.getAttribute('aria-disabled') : String((codex as HTMLButtonElement).disabled)).toBe(phone ? null : 'false');
    await tap(codex);
    expect(control(el).getAttribute('data-recipient-chosen')).toBe('ses_codex');
    await send(el);
    expect(replies().length).toBe(1);
    expect(replies()[0]!.body.to).toEqual({ host: 'codex', session: 'ses_codex' });
    expect(tagSessions(replies()[0]!)).toEqual([]);
  });
}
