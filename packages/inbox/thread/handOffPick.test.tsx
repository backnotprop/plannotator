/**
 * "Hand off" on a row of the reply's "to" list (thread/handOffPick.ts), in the real ThreadPane over a mocked fetch.
 * What this catches:
 * - Send doing nothing with no words typed (the owner: "it won't even let me send the message");
 * - Hand off missing on an agent under "Add an agent" or on a linked computer's, or offered on the thread's owner, an
 *   ended session, an MCP reader or one on an older Plannotator;
 * - a Send that hands the thread off while the chip says plain "to" (another name or a circle picked, Escape, the box
 *   closed and reopened), or one that says "hand off to" and sends a plain reply;
 * - a phone with no way to it: Hand off lives in the row's ⋯ there.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableSession } from '../api';
import { setSessionLabels } from '../sessionLabels';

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
const GONE = (n: number) => ({ kind: 'agent' as const, host: 'claude-code', session: `ses_gone${n}`, name: null });
const M_GONE = (n: number) => `msg_01M4H8AAAAAAAAAAAAAAAAAAA${n}`;
/** Claude Code owns it, Pi wrote, and three earlier sessions of the daily routine ended. */
const TWO_AGENTS = (): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry queue', thread_name: null, resolved_at: null, messages: [agentMessage(M1, CLAUDE, 41), ...[1, 2, 3].map((n) => agentMessage(M_GONE(n), GONE(n), 41 + n)), agentMessage(M2, PI, 45)] });

function session(id: string, host: string, extra: Partial<TaggableSession> = {}): TaggableSession {
  return { session: id, host, kind: 'live', name: null, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: false, ...extra };
}
/** The thread's two agents; a running Claude Code in fern-api; one on a linked computer; an MCP reader; one on an older Plannotator. */
const TAGGABLE = [
  session('ses_claude', 'claude-code', { owner: true, wrote_thread: true }),
  session('ses_pi', 'pi', { wrote_thread: true }),
  session('ses_fern', 'claude-code', { project: FERN }),
  session('ses_studio', 'opencode', { project: { id: 'prj_3', name: 'quill-docs', root: '/work/quill-docs' }, machine: 'mch_studio', machine_name: 'Studio' } as Partial<TaggableSession>),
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
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: { host: 'claude-code', session: 'ses_claude' }, machine: { id: 'mch_laptop', name: 'Laptop' }, sessions: TAGGABLE });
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
async function openReply(phone: boolean, words = '', extra: Record<string, unknown> = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={TWO_AGENTS()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} {...extra} />);
  });
  await settle();
  await settle();
  const reply = [...host.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement | undefined;
  act(() => reply?.click()); // a coordinator's chat: its box is always open
  await settle();
  const text = host.querySelector('textarea') as HTMLTextAreaElement;
  if (words) type(text, words);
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
  await until(() => posted.some((p) => p.path.endsWith('/reply')) || !!q('.ib-rerr, [data-reply-error]'), 'the reply');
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


const chip = () => q<HTMLButtonElement>('[data-recipient-chip]')!;
const handRows = () => [...document.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-hand]')].map((b) => b.dataset.recipientHand);
const handing = () => chip().hasAttribute('data-handing');
const handTag = (session: string) => expect.objectContaining({ session, mode: 'handoff' });

test.skipIf(!hasDom)('a computer: Hand off is on every live agent that does not own the thread, here, under "Add an agent" and on a linked computer; never the owner or an ended one', async () => {
  await openReply(false);
  await openList();
  // Pi wrote last, so the reply goes to it: it has the thread. Claude Code (which started it) can take it.
  expect(handRows().sort()).toEqual(['ses_claude', 'ses_fern', 'ses_studio']);
  // The three ended sessions are one line, its arrow at its right end.
  const fold = q('[data-recipient-fold]')!;
  expect(fold.textContent).toBe('3 ended');
  expect(fold.lastElementChild?.tagName.toLowerCase()).toBe('svg');
  expect(q('[data-recipient-row="ses_gone1"]')).toBeNull();
  await click(fold);
  expect(q('[data-recipient-row="ses_gone1"]')).not.toBeNull();
  expect(handRows()).not.toContain('ses_gone1');
});

test.skipIf(!hasDom)('a computer: Hand off on an agent under "Add an agent", nothing typed: the chip says "hand off to" and Send hands the thread over at once', async () => {
  await openReply(false);
  await openList();
  await click(q('[data-recipient-hand="ses_fern"]'));
  expect(list()).toBeNull();
  expect(handing()).toBe(true);
  expect(chip().textContent).toContain('hand off to');
  expect(chip().getAttribute('data-recipient-chosen')).toBe('ses_fern');
  await send();
  expect(posted.filter((p) => p.path.endsWith('/reply'))).toHaveLength(1);
  const { body } = replyPost();
  expect(body.words).toBe('');
  expect(body.tags).toEqual([handTag('ses_fern')]);
});

test.skipIf(!hasDom)('a computer: a linked computer\'s agent is handed the thread with its computer named on the tag', async () => {
  await openReply(false, 'Take the docs side.');
  await openList();
  await click(q('[data-recipient-hand="ses_studio"]'));
  await send();
  expect(replyPost().body.tags).toEqual([expect.objectContaining({ session: 'ses_studio', mode: 'handoff', machine: 'mch_studio' })]);
});

test.skipIf(!hasDom)('a computer: another name picked after Hand off is a plain reply again', async () => {
  await openReply(false, 'Pi, the queue please.');
  await openList();
  await click(q('[data-recipient-hand="ses_fern"]'));
  await click(chip());
  await until(() => list() !== null, 'the list again');
  await click(q('[data-recipient-row="ses_pi"] .ib-rpick-name'));
  expect(handing()).toBe(false);
  await send();
  const { body } = replyPost();
  expect(JSON.stringify(body.tags ?? [])).not.toContain('handoff');
});

test.skipIf(!hasDom)('a computer: Escape closes the list and keeps the hand-off; the box closed and reopened says plain "to" and sends a plain reply', async () => {
  await openReply(false, 'Over to you.');
  await openList();
  await click(q('[data-recipient-hand="ses_claude"]'));
  await click(chip());
  await until(() => list() !== null, 'the list again');
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await settle();
  expect(list()).toBeNull();
  expect(handing()).toBe(true);
  // Closed (the draft kept) and opened again: the pick is gone with the box.
  const text = q<HTMLTextAreaElement>('textarea')!;
  await key(text, 'Escape');
  await until(() => q('textarea') === null, 'the box to close');
  const again = [...document.querySelectorAll('.ib-pfoot button')].find((b) => /Reply|Edit draft/.test(b.textContent ?? '')) as HTMLButtonElement;
  await click(again);
  await until(() => q('[data-recipient-chip]') !== null, 'the chip again');
  expect(handing()).toBe(false);
  await send();
  expect(JSON.stringify(replyPost().body.tags ?? [])).not.toContain('handoff');
});

test.skipIf(!hasDom)('a phone: the row\'s ⋯ has "Hand off this thread", an added agent\'s too, and Send hands the thread over with nothing typed', async () => {
  await openReply(true);
  await until(() => q('[data-reply-row] [data-recipient]') !== null, 'the control');
  await click(q('[data-reply-row] [data-recipient]'));
  await until(() => addRows().length > 0, 'the sheet\'s add part');
  // No ⋯ menu item on the owner's row; one on the added agent's.
  await click(q('[data-recipient-more="ses_fern"]'));
  await until(() => q('[data-recipient-menu="ses_fern"] [data-recipient-action="handoff"]') !== null, 'the menu');
  expect(q('[data-recipient-menu="ses_fern"]')?.textContent).toContain('Hand off this thread');
  await click(q('[data-recipient-menu="ses_fern"] [data-recipient-action="handoff"]'));
  await until(() => q('[data-sheet][data-shown]') === null, 'the sheet to close');
  expect(q('[data-reply-row] [data-recipient]')?.getAttribute('aria-label')).toMatch(/^Hand off to /);
  await send();
  expect(replyPost().body.tags).toEqual([handTag('ses_fern')]);
});

test.skipIf(!hasDom)('a coordinator\'s chat: no Hand off on any row (its replies keep no tags, so a hand-off would send nothing to anyone)', async () => {
  await openReply(false, '', { coordinatorChat: true, tagSeam: (options: { owner: boolean }[]) => options.filter((o) => !o.owner) });
  await until(() => q('[data-recipient-chip]') !== null, 'the chip');
  await click(q('[data-recipient-chip]'));
  await until(() => q('[data-recipient-row="ses_claude"]') !== null, 'the rows');
  expect(handRows()).toEqual([]);
});

test.skipIf(!hasDom)('a computer: handed off and the new agent has not written yet: Hand off goes back to the former one, never to the one that has it', async () => {
  const handed = { ...agentMessage('msg_01M4H9AAAAAAAAAAAAAAAAAAAA', { kind: 'person' } as InboxMessageWire['author'], 47), body: '', to: { host: 'claude-code', session: 'ses_fern' }, handoff: { from: { host: 'pi', session: 'ses_pi' }, settled_at: '2026-11-01T10:47:10.000Z' }, tags: [{ host: 'claude-code', session: 'ses_fern', wakes: true, mode: 'handoff' }] } as unknown as InboxMessageWire;
  const thread = TWO_AGENTS();
  await openReply(false, '', { thread: { ...thread, messages: [...thread.messages, handed] } });
  await openList();
  expect(handRows()).toContain('ses_pi');
  expect(handRows()).not.toContain('ses_fern');
  await click(q('[data-recipient-hand="ses_pi"]'));
  await send();
  expect(replyPost().body.tags).toEqual([handTag('ses_pi')]);
});
