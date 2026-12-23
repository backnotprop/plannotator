/**
 * "Add an agent" in the reply's "to" list (thread/replyAddAgent.ts), in the real ThreadPane over a mocked fetch. It
 * replaced "Tag another agent". What this catches:
 * - the part offering a session already in the thread, an agent the Inbox cannot wake (an MCP reader), or one on an
 *   older Plannotator ("Add instead" refuses those: the pick would be a tag that is never added);
 * - a pick that does not reach the request as "Add instead" makes it (`tags: [{ host, session, label, mode: "add" }]`
 *   on the reply), or that sends the words to the added agent alone instead of beside the agent they go to;
 * - "Tag another agent" coming back, or typing `@` no longer opening the `@` list;
 * - the thread's own agent picked with @ and gone from the list before Send: the reply losing its name;
 * - the list's keys (↓ ↑ between rows, Enter picks, Escape closes) and a phone's sheet.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setSessionLabels } from '../sessionLabels';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { M1, M2, PROJECT, TAGGABLE, TWO_AGENTS } from './replyAgentsSample';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let taggable = TAGGABLE;
let taggableReads = 0;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  taggable = TAGGABLE;
  taggableReads = 0;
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
    if (path.includes('/taggable')) return (taggableReads++, Response.json({ serverSession: 's', owner: { host: 'claude-code', session: 'ses_claude' }, sessions: taggable }));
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

/** Its session ends: the window, looked at again, reads the `@` list without it. */
async function leavesTheList(session: string) {
  taggable = TAGGABLE.filter((t) => t.session !== session);
  const reads = taggableReads;
  for (const state of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  }
  delete (document as { visibilityState?: unknown }).visibilityState;
  await until(() => taggableReads > reads, 'the list read again');
  await settle(20);
}

test.skipIf(!hasDom)('the agent the reply goes to picked with @, gone from the list before Send: the reply keeps its name, and goes to it once', async () => {
  const text = await openReply(false);
  type(text, '@Pi');
  await until(() => q('[data-tag-option="ses_pi"]') !== null, 'its row in the @ list');
  for (const name of ['ArrowDown', 'Enter']) await key(text, name);
  type(text, `${text.value}take the dead-letter page.`);
  await leavesTheList('ses_pi');
  await send();
  expect(posted.filter((p) => p.path.endsWith('/reply')).map(({ path, body }) => [path.includes(M2), body.recipient_tag, body.tags ?? []])).toEqual([[true, { host: 'pi', session: 'ses_pi', label: 'Pi' }, []]]);
});

test.skipIf(!hasDom)('another agent picked with @, its session ended before Send: the reply goes out once, and still says which agent', async () => {
  const text = await openReply(false);
  type(text, '@Claude');
  await until(() => q('[data-tag-option="ses_fern"]') !== null, 'its row in the @ list');
  while (q('[data-tag-option][aria-selected="true"]')?.dataset.tagOption !== 'ses_fern') await key(text, 'ArrowDown');
  await key(text, 'Enter');
  type(text, `${text.value}look too.`);
  await leavesTheList('ses_fern');
  await send();
  expect(posted.filter((p) => p.path.endsWith('/reply')).map(({ body }) => body.tags)).toEqual([[{ host: 'claude-code', session: 'ses_fern', label: 'Claude Code (fern-api)' }]]);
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

// The owner's case (0.29.33): an added agent picked, the thread's agent unticked or removed. The added agent is live,
// so the first Send gives it the words; before, the untick did nothing and every Send opened the list, posting nothing.
const chosenOf = (el: Element | null) => el?.getAttribute('data-recipient-chosen');
async function pickFernAlone(phone: boolean, drop: string) {
  await openReply(phone);
  const control = () => q(phone ? '[data-reply-row] [data-recipient]' : '[data-recipient-chip]');
  await until(() => control() !== null, 'the control');
  await click(control());
  await until(() => addRows().length > 0, 'the add part');
  await click(q(`[data-recipient-add="ses_fern"]${phone ? '' : ' .ib-rpick-name'}`));
  await click(control());
  await until(() => q(drop) !== null, 'the list again');
  await click(q(drop));
  await until(() => chosenOf(control()) === 'ses_fern', 'the added agent alone');
  if (list()) act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until(() => list() === null, 'the list closed');
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send') ?? null);
  await until(() => posted.some((p) => p.path.endsWith('/reply')) || list() !== null, 'the reply');
  expect(list()).toBeNull();
  expect(posted.filter((p) => p.path.endsWith('/reply')).map((p) => p.body.to)).toEqual([{ host: 'claude-code', session: 'ses_fern' }]);
}

test.skipIf(!hasDom)('a computer: the added agent picked and the other unticked, the first Send goes to it alone', () => pickFernAlone(false, '[data-recipient-tick="ses_pi"]'));
test.skipIf(!hasDom)('a computer: the added agent picked and the thread\'s agent removed, the first Send goes to it', () => pickFernAlone(false, '[data-recipient-remove="ses_pi"]'));
test.skipIf(!hasDom)('a phone: the added agent picked and the other unticked, the first Send goes to it alone', () => pickFernAlone(true, '[data-recipient-tick="ses_pi"]'));
