/**
 * "Start a new one" in the reply's "to" list (thread/replyStartNew.ts), in the real ThreadPane over a mocked fetch.
 * What this catches: the row showing when nothing can start; one startable agent not picked directly, or several not
 * shown to choose from; a pick that starts something or posts anything before Send; the Send not carrying
 * `add_launch` (or carrying the row as a tag); the list's keys not reaching the row; a phone's sheet without it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableSession } from '../api';
import { setSessionLabels } from '../sessionLabels';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

function agentMessage(id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire {
  return { id, project_id: PROJECT.id, thread_id: M1, reply_to: id === M1 ? null : M1, author, subject: id === M1 ? 'Retry queue' : null, body: `Message ${id.slice(-4)}.`, created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`, resolved_at: null, idempotency_key: null, wakes: true };
}
const TWO_AGENTS = (): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry queue', thread_name: null, resolved_at: null, messages: [agentMessage(M1, CLAUDE, 41), agentMessage(M2, PI, 45)] });
function session(id: string, host: string, extra: Partial<TaggableSession> = {}): TaggableSession {
  return { session: id, host, kind: 'live', name: null, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: false, ...extra };
}
const TAGGABLE = [session('ses_claude', 'claude-code', { owner: true, wrote_thread: true }), session('ses_pi', 'pi', { wrote_thread: true })];
const CLAUDE_AGENT = { agent: 'claude-code', name: 'Claude Code', scratch_trusted: true, choices: { models: [], efforts: [], last: { model: 'opus', effort: 'high' } } };
const CODEX_AGENT = { agent: 'codex', name: 'Codex', scratch_trusted: true };
const launchOf = (agents: unknown[]) => ({ agents, projects: [{ id: PROJECT.id, name: PROJECT.name, root: PROJECT.root, exists: true }] });

let launch: unknown = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  launch = null;
  setSessionLabels({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posted.push({ path, body });
      if (path.endsWith('/draft')) return Response.json({ draft: { thread_id: M1, body: body.body, updated_at: new Date(Date.now() + posted.length).toISOString(), ...(body.recipients ? { recipients: body.recipients } : {}) } });
      if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      return Response.json({ questions: [] });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: { host: 'claude-code', session: 'ses_claude' }, sessions: TAGGABLE });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const sessions = TAGGABLE.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: t.wrote_thread }));
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions, ...(launch ? { launch } : {}) });
    }
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const left = replyDraftUnsaved();
  globalThis.fetch = savedFetch;
  setSessionLabels({});
  if (left) throw new Error('the test left a reply draft save on its way, or words not saved');
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await settle(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function openReply(phone: boolean) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={TWO_AGENTS()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />);
  });
  await settle();
  await settle();
  const reply = [...host.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement;
  act(() => reply.click());
  await settle();
  const text = host.querySelector('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Take the dead-letter page.');
    text.dispatchEvent(new Event('input', { bubbles: true }));
    text.focus();
  });
  return text;
}

const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const list = () => q('[data-recipient-list]');
const startRows = () => [...document.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-start-new]')];
const click = async (el: Element | null) => {
  if (!el) throw new Error('nothing to click');
  act(() => (el as HTMLElement).click());
  await settle();
};
const key = async (el: Element, name: string) => {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  await settle();
};
const send = async () => {
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send') ?? null);
  await until(() => posted.some((p) => p.path.endsWith('/reply')), 'the reply');
};
const replyPost = () => posted.find((p) => p.path.endsWith('/reply'))!;
/** Anything posted other than the reply box's own draft saves. */
const postedBeyondDrafts = () => posted.filter((p) => !p.path.endsWith('/draft'));

async function openList() {
  await until(() => q('[data-recipient-chip]') !== null, 'the chip');
  const chip = q<HTMLButtonElement>('[data-recipient-chip]')!;
  await click(chip);
  await until(() => list() !== null, 'the list');
  return chip;
}

test.skipIf(!hasDom)('nothing can start here: no "Start a new one" row', async () => {
  await openReply(false);
  await openList();
  await settle(30);
  expect(startRows()).toEqual([]);
  expect(list()?.textContent).not.toContain('Start a new one');
});

test.skipIf(!hasDom)('one agent can start: the row reads "Start a new one" "in harbor"; a press ticks it, starts nothing, and Send carries add_launch', async () => {
  launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  const row = startRows()[0]!;
  expect(row.textContent).toContain('Start a new one');
  expect(row.querySelector('.ib-cp-stin')?.textContent).toBe('in harbor');
  await click(row.querySelector('.ib-rpick-name'));
  expect(list()).toBeNull();
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  // The pick starts nothing: no request but the draft's.
  expect(postedBeyondDrafts()).toEqual([]);
  // Open again: the row is ticked and named as New message names a session not started yet.
  await click(chip);
  await until(() => startRows().length === 1, 'the list again');
  expect(startRows()[0]!.textContent).toContain('New Claude Code session');
  expect(startRows()[0]!.querySelector('[data-recipient-tick]')?.getAttribute('aria-checked')).toBe('true');
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  await send();
  const { path, body } = replyPost();
  expect(path).toContain(M2);
  expect(body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high' });
  expect(body.tags).toBeUndefined();
  expect(body.to).toBeUndefined();
});

test.skipIf(!hasDom)('unticked, it is gone from the Send', async () => {
  launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  await click(chip);
  await until(() => startRows().length === 1, 'the list again');
  await click(startRows()[0]!.querySelector('[data-recipient-tick]'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
  await click(chip);
  await send();
  expect(replyPost().body.add_launch).toBeUndefined();
});

test.skipIf(!hasDom)('several agents can start: a press shows one row per agent and keeps the list open; a pick ticks that one', async () => {
  launch = launchOf([CLAUDE_AGENT, CODEX_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  await click(startRows()[0]!.querySelector('.ib-rpick-name'));
  expect(list()).not.toBeNull();
  expect(startRows().map((r) => r.textContent?.replace('in harbor', '').trim())).toEqual(['Claude Code', 'Codex']);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi');
  await click(startRows()[1]!.querySelector('.ib-rpick-name'));
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:codex');
  expect(postedBeyondDrafts()).toEqual([]);
  await send();
  expect(replyPost().body.add_launch).toEqual({ agent: 'codex', label: 'Codex' });
});

test.skipIf(!hasDom)('keys: ↑ from the chip reaches the row (the last), Enter picks it, Escape closes the list', async () => {
  launch = launchOf([CLAUDE_AGENT]);
  await openReply(false);
  const chip = await openList();
  await until(() => startRows().length === 1, 'the start row');
  act(() => chip.focus());
  await key(chip, 'ArrowUp');
  const name = startRows()[0]!.querySelector<HTMLButtonElement>('.ib-rpick-name')!;
  expectFocusOn(name, 'the start row');
  // Enter on a focused button presses it (the browser's own): the press is a click.
  await click(document.activeElement);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  await click(chip);
  await until(() => list() !== null, 'the list again');
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(list()).toBeNull();
});

test.skipIf(!hasDom)('a phone: the sheet has the row; a tap ticks it and closes the sheet, and Send carries add_launch', async () => {
  launch = launchOf([CLAUDE_AGENT]);
  await openReply(true);
  await until(() => q('[data-reply-row] [data-recipient]') !== null, 'the control');
  await click(q('[data-reply-row] [data-recipient]'));
  await until(() => startRows().length === 1, 'the sheet\'s start row');
  expect(startRows()[0]!.textContent).toContain('Start a new one');
  expect(startRows()[0]!.textContent).toContain('in harbor');
  await click(startRows()[0]!);
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  expect(q('[data-reply-row] [data-recipient]')?.getAttribute('data-recipient-chosen')).toBe('ses_pi add-new:claude-code');
  await send();
  expect(replyPost().body.add_launch).toEqual({ agent: 'claude-code', label: 'Claude Code', model: 'opus', effort: 'high' });
});
