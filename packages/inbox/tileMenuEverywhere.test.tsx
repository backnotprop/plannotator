/**
 * Every file tile of a message has its ⋯, here, through the tailnet and on a
 * phone (the owner, 2026-11-29: "file attachments need the three ellipses
 * popover menu where one option is an add as an attachment, the other is
 * download"). Its list leads with Add to your reply (the tile's own button is
 * gone; the same action and words, reuse.tsx) and Download. A far message
 * (messageArming.tsx) still draws the ⋯ plain, with no menu behind it, until a
 * press arms it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { ReuseApi, ReuseVersion } from './reuse';
import type { MessageArms } from './messageArming';

const hasDom = typeof document !== 'undefined';
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');
const { ReuseContext } = (hasDom ? await import('./reuse') : {}) as typeof import('./reuse');
const { ArmScope } = (hasDom ? await import('./messageArming') : {}) as typeof import('./messageArming');

function file(id: string, name: string, kind: string): InboxAttachmentState {
  return {
    id,
    name,
    path: `/work/harbor/${name}`,
    kind: kind as InboxAttachmentState['kind'],
    named_path: null,
    sent_sha256: 'a'.repeat(64),
    size: 1000,
    sent_at: '2026-11-29T10:42:00.000Z',
    sent_mtime: '2026-11-29T10:42:00.000Z',
    message_id: 'msg_01K7M1MMMMMMMMMMMMMMMMMMMM',
    changed_since_sent: false,
    unavailable: null,
    current: { sha256: 'a'.repeat(64), size: 1000, mtime: '2026-11-29T10:42:00.000Z' },
  };
}

const plan = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'plan.md', 'markdown');
const bundle = file('att_01K7ZZZZZZZZZZZZZZZZZZZZZZ', 'build.zip', 'file');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function render(node: ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 60; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

const dotsOf = (a: InboxAttachmentState) => host!.querySelector<HTMLButtonElement>(`[data-open-in-tile="${a.id}"] button[data-open-in-more="${a.id}"]`);
const menuOf = (a: InboxAttachmentState) => document.querySelector<HTMLElement>(`[data-open-in-menu="${a.id}"]:not([data-tile-context])`);
const labelsOf = (menu: ParentNode) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);

async function openDots(a: InboxAttachmentState): Promise<HTMLElement> {
  await act(async () => dotsOf(a)!.click());
  await until(() => menuOf(a) !== null, `${a.name}'s menu`);
  return menuOf(a)!;
}

async function closeMenu(a: InboxAttachmentState) {
  await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until(() => menuOf(a) === null, `${a.name}'s menu to close`);
}

/** The thread's reply as reuse.tsx sees it: what is in it, and every toggle asked for. */
function Reply({ children, toggles, target = 'reply' }: { children: ReactNode; toggles: string[]; target?: ReuseApi['target'] }) {
  const [added, setAdded] = useState<string[]>([]);
  const api: ReuseApi = {
    target,
    isAdded: (f, version) => added.includes(`${f.id}:${version}`),
    toggle: (f, version?: ReuseVersion) => {
      toggles.push(`${f.id}:${version}`);
      const key = `${f.id}:${version}`;
      setAdded((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]));
    },
    fileOf: () => undefined,
  };
  return <ReuseContext.Provider value={api}>{children}</ReuseContext.Provider>;
}

test.skipIf(!hasDom)('through the tailnet a file tile has its ⋯, with Add to your reply and Download first; the tile has no button of its own', async () => {
  const toggles: string[] = [];
  await render(
    <Reply toggles={toggles}>
      <AttachmentTiles attachments={[plan, bundle]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />
    </Reply>,
  );
  for (const a of [plan, bundle]) {
    expect(dotsOf(a)?.getAttribute('aria-label')).toBe(`More: ${a.name}`);
    expect(host!.querySelector(`[data-open-in-tile="${a.id}"] [data-reuse]`)).toBeNull();
    const menu = await openDots(a);
    const labels = labelsOf(menu);
    expect(labels.slice(0, 2)).toEqual(['Add to your reply', 'Download']);
    expect(menu.querySelector<HTMLAnchorElement>('[data-tile-download]')!.getAttribute('href')).toBe(`/api/inbox/attachments/${a.id}/download`);
    expect(menu.querySelector<HTMLAnchorElement>('[data-tile-download]')!.getAttribute('download')).toBe(a.name);
    await closeMenu(a);
  }
});

test.skipIf(!hasDom)('Add to your reply from the ⋯ adds the file as the button did, and then offers to take it out', async () => {
  const toggles: string[] = [];
  await render(
    <Reply toggles={toggles}>
      <AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} openIn="apps" />
    </Reply>,
  );
  let menu = await openDots(plan);
  const add = menu.querySelector<HTMLElement>(`[data-tile-reuse="${plan.id}"]`)!;
  expect(add.getAttribute('data-reuse-state')).toBe('idle');
  await act(async () => add.click());
  // The version the tile opens, as the button's `readableVersion(file)`.
  expect(toggles).toEqual([`${plan.id}:current`]);
  await until(() => menuOf(plan) === null, 'the menu to close after the pick');
  menu = await openDots(plan);
  const out = menu.querySelector<HTMLElement>(`[data-tile-reuse="${plan.id}"]`)!;
  expect(out.getAttribute('data-reuse-state')).toBe('added');
  expect(out.textContent).toBe('In your reply. Click to take it out');
  await act(async () => out.click());
  expect(toggles).toEqual([`${plan.id}:current`, `${plan.id}:current`]);
  await until(() => menuOf(plan) === null, 'the menu to close');
  menu = await openDots(plan);
  expect(menu.querySelector(`[data-tile-reuse="${plan.id}"]`)!.getAttribute('data-reuse-state')).toBe('idle');
});

test.skipIf(!hasDom)("an archived thread's tile offers New message with this; another machine's thread has no Add, and Download still leads", async () => {
  await render(
    <Reply toggles={[]} target="new">
      <AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />
    </Reply>,
  );
  expect(labelsOf(await openDots(plan))[0]).toBe('New message with this');
  await closeMenu(plan);
  act(() => root!.unmount());
  host!.remove();
  // No provider: no Add to your reply, as there was no button.
  await render(<AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />);
  const menu = await openDots(plan);
  expect(menu.querySelector('[data-tile-reuse]')).toBeNull();
  expect(labelsOf(menu)[0]).toBe('Download');
});

test.skipIf(!hasDom)('a far message: its tile ⋯ is drawn plain with no menu behind it; a press arms the message', async () => {
  const armed: string[] = [];
  const arms: MessageArms = {
    armed: () => false,
    subscribe: () => () => {},
    ref: () => () => {},
    element: () => null,
    arm: (id) => void armed.push(id),
    settled: () => {},
    disconnect: () => {},
  };
  await render(
    <Reply toggles={[]}>
      <ArmScope arms={arms} id="msg_far">
        <AttachmentTiles attachments={[plan, bundle]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />
      </ArmScope>
    </Reply>,
  );
  for (const a of [plan, bundle]) {
    const dots = dotsOf(a)!;
    expect(dots.getAttribute('aria-label')).toBe(`More: ${a.name}`);
    // The plain ⋯: no menu trigger mounted (an armed one is ui's DropdownMenuTrigger, `data-slot`, with a tooltip).
    expect(dots.getAttribute('aria-expanded')).toBe('false');
    expect(dots.hasAttribute('data-slot')).toBe(false);
    expect(dots.hasAttribute('data-base-ui-tooltip-trigger')).toBe(false);
  }
  // Near the view (armed), the same tile's ⋯ is the real trigger.
  act(() => root!.unmount());
  host!.remove();
  await render(<AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />);
  expect(dotsOf(plan)!.getAttribute('data-slot')).toBe('dropdown-menu-trigger');
  act(() => root!.unmount());
  host!.remove();
  await render(
    <ArmScope arms={arms} id="msg_far">
      <AttachmentTiles attachments={[plan, bundle]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />
    </ArmScope>,
  );
  expect(document.querySelector('[data-open-in-menu]')).toBeNull();
  await act(async () => dotsOf(plan)!.click());
  expect(armed).toEqual(['msg_far']);
});
