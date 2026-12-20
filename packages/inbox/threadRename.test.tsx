/**
 * Rename… on a thread (the owner, 2026-11-29): the ⋯ menu's item turns the bar's title into the project rename field
 * holding the name, all selected. Enter saves it (one POST of the trimmed name to the thread's `name` route) and gives
 * ⋯ its focus back; Escape and leaving the field cancel with nothing sent; an empty name is refused with nothing sent;
 * a refused save keeps the field. A row's Rename… asks for the same field once the thread opens. A linked machine's
 * thread that does not take the mark offers no Rename…. An agent's rename while the field is open is never reverted
 * by Enter on the untouched field.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { startThreadRename } = (hasDom ? await import('./thread/threadRename') : {}) as typeof import('./thread/threadRename');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-29T09:00:00.000Z' };
const ROOT = 'msg_R1';

function message(id: string, minute: number): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' },
    subject: id === ROOT ? 'Bob Tully wants the rollback notes checked before the drill' : null,
    subject_question: null,
    body: `Update ${minute}.`,
    created_at: `2026-11-29T18:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
  };
}

const THREAD: InboxThread = { thread_id: ROOT, project: PROJECT, subject: 'Bob Tully wants the rollback notes checked before the drill', thread_name: 'Harbor rollback notes', resolved_at: null, messages: [message(ROOT, 10), message('msg_R2', 11)] };

let root: Root | null = null;
let host: HTMLElement | null = null;
const posted: { path: string; body: Record<string, unknown> }[] = [];
let refuse = false;
const savedFetch = globalThis.fetch;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  posted.length = 0;
  refuse = false;
  globalThis.fetch = savedFetch;
});

async function settle() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(thread: InboxThread = THREAD, coordinatorChat = false) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') posted.push({ path, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
    if (path.endsWith('/name') && refuse) return Response.json({ error: 'Another open thread in this project is already named "Harbor berth list".', code: 'thread_name_taken' }, { status: 409 });
    if (path.endsWith('/name')) return Response.json({ thread_id: ROOT, thread_name: 'x' });
    return Response.json({});
  }) as typeof fetch;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<ThreadPane coordinatorChat={coordinatorChat} thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  await settle();
}

async function press(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await settle();
}

const head = () => host!.querySelector<HTMLElement>('.ib-phead')!;
const field = () => head().querySelector<HTMLInputElement>('[data-renaming] input[data-project-name-field]');
const title = () => head().querySelector('[data-header-name-words]')?.textContent ?? null;
const menu = () => document.querySelector<HTMLElement>('[data-thread-menu]');

async function rename() {
  await press(head().querySelector('[data-thread-more]')!);
  const items = [...menu()!.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim());
  expect(items.indexOf('Rename thread…')).toBe(items.indexOf('Copy thread') - 1);
  await press(menu()!.querySelector('[data-thread-rename-item]')!);
  return field()!;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(input: HTMLInputElement, name: string) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('Rename… turns the title into a field holding the name, all selected; Enter sends the trimmed name once and hands ⋯ the focus', async () => {
  await render();
  expect(title()).toBe('Harbor rollback notes');
  const input = await rename();
  expect(input.value).toBe('Harbor rollback notes');
  expectFocusOn(input, 'the name field');
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Harbor rollback notes'.length]);
  await type(input, '  Rollback drill ');
  await key(input, 'Enter');
  expect(posted.filter((p) => p.path.endsWith('/name'))).toEqual([{ path: `/api/inbox/threads/${ROOT}/name`, body: expect.objectContaining({ name: 'Rollback drill' }) }]);
  expect(field()).toBeNull();
  expectFocusOn(head().querySelector('[data-thread-more]'), "the thread's ⋯");
});

test.skipIf(!hasDom)('Escape and leaving the field cancel with nothing sent; an empty name is refused with nothing sent and the field stays', async () => {
  await render();
  let input = await rename();
  await type(input, 'Rollback drill');
  await key(input, 'Escape');
  expect(field()).toBeNull();
  expect(title()).toBe('Harbor rollback notes');

  input = await rename();
  await type(input, 'Rollback drill');
  await act(async () => {
    input.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: document.body }));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
  });
  await settle();
  expect(field()).toBeNull();

  input = await rename();
  await type(input, '   ');
  await key(input, 'Enter');
  expect(field()).not.toBeNull();
  expect(field()!.getAttribute('aria-invalid')).toBe('true');
  expect(posted.filter((p) => p.path.endsWith('/name'))).toEqual([]);
});

test.skipIf(!hasDom)('a refused save (another open thread has the name) keeps the field open with the words typed', async () => {
  await render();
  refuse = true;
  const input = await rename();
  await type(input, 'Harbor berth list');
  await key(input, 'Enter');
  expect(posted.filter((p) => p.path.endsWith('/name')).length).toBe(1);
  expect(field()?.value).toBe('Harbor berth list');
});

test.skipIf(!hasDom)("a row's Rename… (asked before the thread opens) shows the field when the thread's bar draws", async () => {
  act(() => startThreadRename(ROOT));
  await render();
  expect(field()?.value).toBe('Harbor rollback notes');
  await key(field()!, 'Escape');
  expect(field()).toBeNull();
});

test.skipIf(!hasDom)('an unnamed thread: the field holds its heading', async () => {
  await render({ ...THREAD, thread_name: null });
  const input = await rename();
  expect(input.value).toBe('Bob Tully wants the rollback notes checked before the drill');
  await key(input, 'Escape');
});

test.skipIf(!hasDom)("an agent renames the thread while the field is open: Enter on the untouched field sends nothing and keeps the agent's name", async () => {
  await render();
  await rename();
  act(() => {
    root!.render(<ThreadPane thread={{ ...THREAD, thread_name: 'Rollback drill notes' }} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  await settle();
  expect(field()?.value).toBe('Harbor rollback notes');
  await key(field()!, 'Enter');
  expect(posted.filter((p) => p.path.endsWith('/name'))).toEqual([]);
  expect(field()).toBeNull();
  expect(title()).toBe('Rollback drill notes');
});

test.skipIf(!hasDom)('a stored name with two spaces in it: Enter on the untouched field sends nothing, before and after an agent renames the thread', async () => {
  const spaced = { ...THREAD, thread_name: 'Harbor  notes' };
  await render(spaced);
  await rename();
  await key(field()!, 'Enter');
  expect(field()).toBeNull();
  await rename();
  act(() => {
    root!.render(<ThreadPane thread={{ ...spaced, thread_name: 'Fresh notes' }} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  await settle();
  expect(field()?.value).toBe('Harbor  notes');
  await key(field()!, 'Enter');
  expect(posted.filter((p) => p.path.endsWith('/name'))).toEqual([]);
  expect(field()).toBeNull();
  expect(title()).toBe('Fresh notes');
});

async function inCoordinatorChat(check: () => Promise<void>) {
  const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinator/coordinatorStore');
  try {
    setCoordinatorsForTest(true, [{ id: 'coo_01KBZ0000000000000000000AB', thread_id: ROOT, name: 'Ops desk', managed: [], created_at: THREAD.messages[0]!.created_at }]);
    await render(THREAD, true);
    await check();
  } finally {
    act(() => root?.unmount());
    root = null;
    resetCoordinatorsForTest();
  }
}

test.skipIf(!hasDom)('Rename coordinator starts with the displayed coordinator name when the chat has a different title', () =>
  inCoordinatorChat(async () => {
    await press(head().querySelector('[data-thread-more]')!);
    await press(menu()!.querySelector('[data-thread-rename-item]')!);
    const input = field()!;
    const initial = input.value;
    await key(input, 'Escape');
    expect(initial).toBe('Ops desk');
  }));

test.skipIf(!hasDom)('the reply field names the coordinator for screen readers too', () =>
  inCoordinatorChat(async () => {
    expect(host!.querySelector('[data-reply-button]')).toBeNull();
    const box = host!.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
    expect(box.placeholder).toBe('Message Ops desk');
    expect(box.getAttribute('aria-label')).toContain('Ops desk');
  }));

test.skipIf(!hasDom)("Rename coordinator can take its chat's own title: that is a new name for it, so it is sent", () =>
  inCoordinatorChat(async () => {
    await press(head().querySelector('[data-thread-more]')!);
    await press(menu()!.querySelector('[data-thread-rename-item]')!);
    const input = field()!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, THREAD.thread_name!);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Enter');
    await settle();
    expect(posted.filter((p) => p.path.endsWith('/name')).map((p) => p.body.name)).toEqual([THREAD.thread_name]);
  }));

test.skipIf(!hasDom)(`worker controls in the tabs: one heading, no second close, Rename returns focus to More`, async () => {
  const { WorkerHeader } = await import('./coordinator/workerHeader');
  await render();
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  try {
    const mount = (active: boolean) => act(async () => {
      root!.render(
        <WorkerHeader.Provider value={{ tight: true, slot: active ? slot : null }}>
          <ThreadPane coordinatorWorker thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}}
            onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
        </WorkerHeader.Provider>,
      );
    });
    await mount(true);
    expect(host!.querySelectorAll('h2.ib-subject')).toHaveLength(1);
    expect(host!.querySelector('section.ib-pane')!.getAttribute('aria-label')).toBe(THREAD.thread_name);
    expect(document.querySelector('[aria-label="Close the thread"]')).toBeNull();
    const more = slot.querySelector('[data-thread-more]')!;
    await press(more);
    await press(menu()!.querySelector('[data-thread-rename-item]')!);
    const editor = host!.querySelector<HTMLInputElement>('[data-renaming] input')!;
    expectFocusOn(editor, 'worker rename field');
    await key(editor, 'Escape');
    expectFocusOn(more, 'worker menu after cancelling a rename');
    await mount(false);
    expect(slot.querySelector('button')).toBeNull();
    await mount(true);
    expect(slot.querySelectorAll('[data-thread-more]')).toHaveLength(1);
  } finally {
    slot.remove();
  }
});
