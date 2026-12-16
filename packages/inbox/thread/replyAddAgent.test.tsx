/**
 * "Add an agent" in the reply's "to" list (thread/replyAddAgent.ts), in the real ThreadPane over a mocked fetch. It
 * replaced "Tag another agent". What this catches:
 * - the part offering a session already in the thread, an agent the Inbox cannot wake (an MCP reader), or one on an
 *   older Plannotator ("Add instead" refuses those: the pick would be a tag that is never added);
 * - a pick that does not reach the request as "Add instead" makes it (`tags: [{ host, session, label, mode: "add" }]`
 *   on the reply), or that sends the words to the added agent alone instead of beside the agent they go to;
 * - "Tag another agent" coming back, or typing `@` no longer opening the `@` list;
 * - the list's keys (↓ ↑ between rows, Enter picks, Escape closes) and a phone's sheet.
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
const FERN = { id: 'prj_2', name: 'fern-api', root: '/work/fern-api' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

function agentMessage(id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: id === M1 ? null : M1,
    author,
    subject: id === M1 ? 'Retry queue' : null,
    body: `Message ${id.slice(-4)}.`,
    created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
}
const TWO_AGENTS = (): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry queue', thread_name: null, resolved_at: null, messages: [agentMessage(M1, CLAUDE, 41), agentMessage(M2, PI, 45)] });

function session(id: string, host: string, extra: Partial<TaggableSession> = {}): TaggableSession {
  return { session: id, host, kind: 'live', name: null, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: false, ...extra };
}
/** The thread's two agents; a running Claude Code in fern-api; an MCP reader; a session on an older Plannotator. */
const TAGGABLE = [
  session('ses_claude', 'claude-code', { owner: true, wrote_thread: true }),
  session('ses_pi', 'pi', { wrote_thread: true }),
  session('ses_fern', 'claude-code', { project: FERN }),
  session('ses_reader', 'codex', { kind: 'mcp' }),
  session('ses_old', 'opencode', { taggable: false }),
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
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
      const sessions = TAGGABLE.filter((t) => t.kind === 'live').map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: t.wrote_thread }));
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions });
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

/** The thread with its reply box open, words in it, and the `@` list read. */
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
  type(text, 'Take the dead-letter page.');
  act(() => text.focus());
  return text;
}
function type(text: HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, value);
    text.setSelectionRange(value.length, value.length);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const list = () => q('[data-recipient-list]');
const addRows = () => [...document.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-add]')].map((r) => r.dataset.recipientAdd);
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

/** The computer's chip, once the `@` list is read and the add part is in its list. */
async function openList() {
  const chip = await (async () => {
    await until(() => q('[data-recipient-chip]') !== null, 'the chip');
    return q<HTMLButtonElement>('[data-recipient-chip]')!;
  })();
  await click(chip);
  await until(() => addRows().length > 0, 'the add part');
  return chip;
}

test.skipIf(!hasDom)('a computer: "Add an agent" lists only running sessions the Inbox can add that are not in the thread, and "Tag another agent" is gone', async () => {
  await openReply(false);
  await openList();
  expect(q('[data-recipient-add-head]')?.textContent).toBe('Add an agent');
  // The fern-api session only: not the thread's own two, not the MCP reader, not the one on an older Plannotator.
  expect(addRows()).toEqual(['ses_fern']);
  // Named as the list names agents beside the thread's own Claude Code: by its folder.
  expect(q('[data-recipient-add="ses_fern"]')?.textContent).toContain('Claude Code (fern-api)');
  expect(q('[data-recipient-tag]')).toBeNull();
  expect(list()?.textContent).not.toContain('Tag another agent');
});

test.skipIf(!hasDom)('a computer: a pick adds the agent beside the one the reply goes to, and Send asks the server to add it as "Add instead" does', async () => {
  await openReply(false);
  const chip = await openList();
  await click(q('[data-recipient-add="ses_fern"] .ib-rpick-name'));
  // The list closes; the chip now names two.
  expect(list()).toBeNull();
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi ses_fern');
  await send();
  const { path, body } = replyPost();
  // The words answer Pi's message (the agent they went to), and the added agent rides it as an added tag.
  expect(path).toContain(M2);
  expect(body.to).toBeUndefined();
  expect(body.tags).toEqual([{ host: 'claude-code', session: 'ses_fern', label: expect.any(String), mode: 'add' }]);
});

test.skipIf(!hasDom)('a computer: typing @ still opens the @ list', async () => {
  const text = await openReply(false);
  type(text, 'Take the dead-letter page. @');
  await until(() => q('[data-tag-picker]') !== null, 'the @ list');
});

test.skipIf(!hasDom)('a computer: ↓ ↑ move between the list\'s rows, Enter on the add row picks it, Escape closes the list', async () => {
  await openReply(false);
  const chip = await openList();
  const names = () => [...document.querySelectorAll<HTMLButtonElement>('[data-recipient-list] .ib-rpick-name')];
  // From the chip that opened it (the list is portaled away, so Tab does not reach it): ↓ goes in, ↑ to its last row.
  act(() => chip.focus());
  await key(chip, 'ArrowUp');
  expectFocusOn(q('[data-recipient-add="ses_fern"] .ib-rpick-name')!, 'the last row');
  act(() => chip.focus());
  await key(chip, 'ArrowDown');
  expectFocusOn(names()[0]!, 'the first row');
  await key(names()[0]!, 'ArrowDown');
  expectFocusOn(names()[1]!, 'the second row');
  await key(names()[1]!, 'ArrowDown');
  const add = q<HTMLButtonElement>('[data-recipient-add="ses_fern"] .ib-rpick-name')!;
  expectFocusOn(add, 'the add row');
  await key(add, 'ArrowUp');
  expectFocusOn(names()[1]!, 'back on the second row');
  // Enter on a focused button presses it (the browser's own): the press is a click.
  await key(names()[1]!, 'ArrowDown');
  await click(document.activeElement);
  expect(chip.getAttribute('data-recipient-chosen')).toBe('ses_pi ses_fern');
  await click(chip);
  await until(() => list() !== null, 'the list again');
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(list()).toBeNull();
});

test.skipIf(!hasDom)('a phone: the sheet has the same part; a tap adds the agent and closes the sheet, and Send adds it', async () => {
  await openReply(true);
  const control = await (async () => {
    await until(() => q('[data-reply-row] [data-recipient]') !== null, 'the control');
    return q<HTMLButtonElement>('[data-reply-row] [data-recipient]')!;
  })();
  await click(control);
  await until(() => addRows().length > 0, 'the sheet\'s add part');
  expect(q('[data-recipient-add-head]')?.textContent).toBe('Add an agent');
  expect(addRows()).toEqual(['ses_fern']);
  expect(q('[data-recipient-tag]')).toBeNull();
  await click(q('[data-recipient-add="ses_fern"]'));
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  // One agent's pill becomes the marks with a count: the control is drawn again.
  expect(q('[data-reply-row] [data-recipient]')?.getAttribute('data-recipient-chosen')).toBe('ses_pi ses_fern');
  await send();
  expect(replyPost().body.tags).toEqual([{ host: 'claude-code', session: 'ses_fern', label: expect.any(String), mode: 'add' }]);
});

// The owner's case (0.29.33): an agent picked under "Add an agent" and the thread's agent taken out of the choice
// (unticked, or removed from the thread). The added agent is live, so it takes the words alone, at the first Send;
// before, its row could never lead: the untick did nothing and every Send opened the list and posted nothing.
const chosenOf = (el: Element | null) => el?.getAttribute('data-recipient-chosen');
const sendOnce = async (wait: () => boolean) => {
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send') ?? null);
  await until(() => posted.some((p) => p.path.endsWith('/reply')) || wait(), 'the reply');
  expect(list()).toBeNull();
  expect(posted.filter((p) => p.path.endsWith('/reply'))).toHaveLength(1);
};

test.skipIf(!hasDom)('a computer: the added agent picked and the other unticked, Send goes to the added agent alone', async () => {
  await openReply(false);
  const chip = await openList();
  await click(q('[data-recipient-add="ses_fern"] .ib-rpick-name'));
  await click(chip);
  await until(() => list() !== null, 'the list again');
  await click(q('[data-recipient-tick="ses_pi"]'));
  expect(chosenOf(chip)).toBe('ses_fern');
  await sendOnce(() => list() !== null);
  const { body } = replyPost();
  expect(body.to).toEqual({ host: 'claude-code', session: 'ses_fern' });
  expect(body.tags).toBeUndefined();
});

test.skipIf(!hasDom)('a computer: the added agent picked and the thread\'s agent removed, the first Send goes to the added agent', async () => {
  await openReply(false);
  const chip = await openList();
  await click(q('[data-recipient-add="ses_fern"] .ib-rpick-name'));
  await click(chip);
  await until(() => list() !== null, 'the list again');
  await click(q('[data-recipient-remove="ses_pi"]'));
  await until(() => posted.some((p) => p.path.endsWith('/remove-agent')), 'the removal');
  await settle();
  expect(chosenOf(chip)).toBe('ses_fern');
  if (list()) await click(chip);
  await sendOnce(() => list() !== null);
  expect(replyPost().body.to).toEqual({ host: 'claude-code', session: 'ses_fern' });
});

test.skipIf(!hasDom)('a phone: the added agent picked and the other unticked, Send goes to the added agent alone', async () => {
  await openReply(true);
  await until(() => q('[data-reply-row] [data-recipient]') !== null, 'the control');
  const control = () => q<HTMLButtonElement>('[data-reply-row] [data-recipient]')!;
  await click(control());
  await until(() => addRows().length > 0, 'the sheet\'s add part');
  await click(q('[data-recipient-add="ses_fern"]'));
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  await click(control());
  await until(() => q('[data-recipient-tick="ses_pi"]') !== null, 'the sheet again');
  await click(q('[data-recipient-tick="ses_pi"]'));
  expect(chosenOf(control())).toBe('ses_fern');
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  const close = q('[data-sheet][data-shown]');
  if (close) {
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  }
  await sendOnce(() => q('[data-sheet][data-shown]') !== null);
  expect(replyPost().body.to).toEqual({ host: 'claude-code', session: 'ses_fern' });
});
