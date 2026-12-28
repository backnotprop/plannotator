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
import { expectFocusNotOn, expectFocusOn } from '../../tests/helpers/focus';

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
  // With a reply to add to, the tile once drew its own add-to-reply button (`data-reuse`) beside it, on every surface.
  expect(host!.querySelector('[data-reuse]')).toBeNull();
  for (const a of [plan, bundle]) {
    expect(dotsOf(a)?.getAttribute('aria-label')).toBe(`More: ${a.name}`);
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

test.skipIf(!hasDom)('a far message: its tile ⋯ is drawn plain with no menu behind it; the first press arms the message and opens the menu', async () => {
  const armed: string[] = [];
  let isArmed = false;
  const listeners = new Set<() => void>();
  const arms: MessageArms = {
    armed: () => isArmed,
    reached: () => null,
    subscribe: (_id, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ref: () => () => {},
    element: () => null,
    arm: (id) => {
      armed.push(id);
      isArmed = true;
      for (const listener of listeners) listener();
    },
    settled: () => {}, words: () => null, back: () => false, drawn: () => {}, refit: () => {},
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
    // In Safari's Tab order as the armed trigger is (a button without an explicit tabIndex is skipped there).
    expect(dots.getAttribute('tabindex')).toBe('0');
  }
  expect(document.querySelector('[data-open-in-menu]')).toBeNull();
  // One press: the message arms, the real trigger takes the plain one's place, and its menu is open.
  await act(async () => dotsOf(plan)!.click());
  expect(armed).toEqual(['msg_far']);
  await until(() => menuOf(plan) !== null, "plan.md's menu after the first press");
  expect(labelsOf(menuOf(plan)!).slice(0, 2)).toEqual(['Add to your reply', 'Download']);
  expect(dotsOf(plan)!.getAttribute('data-slot')).toBe('dropdown-menu-trigger');
});

const keyDown = (target: Element, key: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

/** Tab to the ⋯ and press Enter: a button's Enter is its click (detail 0, a keyboard's), which happy-dom does not send itself. */
async function openByKeys(a: InboxAttachmentState): Promise<HTMLElement> {
  const dots = dotsOf(a)!;
  await act(async () => {
    dots.focus();
    keyDown(dots, 'Enter');
    dots.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
  });
  await until(() => menuOf(a)?.contains(document.activeElement) === true, `${a.name}'s menu, focused`);
  return menuOf(a)!;
}

/** Enter on a menu item: Base UI's item takes the key as its click. */
async function pickByKeys(item: HTMLElement) {
  await act(async () => {
    item.focus();
    keyDown(item, 'Enter');
  });
}

test.skipIf(!hasDom)('on this computer the list holds Add to your reply and Download, then Open side by side and Open full screen', async () => {
  await render(
    <Reply toggles={[]}>
      <AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} onOpenAs={() => {}} openIn="apps" />
    </Reply>,
  );
  expect(host!.querySelector('[data-reuse]')).toBeNull();
  const menu = await openDots(plan);
  expect(labelsOf(menu).slice(0, 4)).toEqual(['Add to your reply', 'Download', 'Open side by side', 'Open full screen']);
  // Add and Download are one group; Open as the next, after a separator.
  const kids = [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) => el.getAttribute('role') === 'separator' ? '|' : el.textContent);
  expect(kids.slice(0, 5)).toEqual(['Add to your reply', 'Download', '|', 'Open side by side', 'Open full screen']);
});

test.skipIf(!hasDom)('by keys, Add to your reply and Escape put focus back on the ⋯; Open as leaves it in the pane; a pointer pick moves none', async () => {
  const toggles: string[] = [];
  // The pane takes focus once it has drawn (AttachmentPane's `focusRequest`), after the menu has let the page go.
  const pane = document.createElement('button');
  document.body.appendChild(pane);
  await render(
    <Reply toggles={toggles}>
      <AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} onOpenAs={() => void setTimeout(() => pane.focus(), 0)} openIn="tab" />
    </Reply>,
  );
  try {
    let menu = await openByKeys(plan);
    await pickByKeys(menu.querySelector<HTMLElement>(`[data-tile-reuse="${plan.id}"]`)!);
    expect(toggles).toEqual([`${plan.id}:current`]);
    await until(() => menuOf(plan) === null && document.activeElement === dotsOf(plan), 'focus back on the ⋯ after Add');
    menu = await openByKeys(plan);
    await act(async () => void keyDown(document.activeElement!, 'Escape'));
    await until(() => menuOf(plan) === null && document.activeElement === dotsOf(plan), 'focus back on the ⋯ after Escape');
    menu = await openByKeys(plan);
    await pickByKeys(menu.querySelector<HTMLElement>('[data-open-as="side"]')!);
    await until(() => menuOf(plan) === null, 'the menu to close after Open as');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expectFocusOn(pane, 'the pane Open as opened');
    // A pointer: the pick moves no focus (the case `finalFocus={false}` was for).
    pane.blur();
    menu = await openDots(plan);
    const item = menu.querySelector<HTMLElement>(`[data-tile-reuse="${plan.id}"]`)!;
    await act(async () => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        item.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
      }
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(toggles).toEqual([`${plan.id}:current`, `${plan.id}:current`]);
    await until(() => menuOf(plan) === null, 'the menu to close after a pointer pick');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expectFocusNotOn(dotsOf(plan), "the plan's ⋯");
  } finally {
    pane.remove();
  }
});

test.skipIf(!hasDom)("Escape in a header band tile's ⋯ menu closes the menu only: the band's own Escape never sees it", async () => {
  const bandEscapes: number[] = [];
  // The band's handler as Thread.tsx's `closeHeaderOnEscape`: an Escape not yet taken (`defaultPrevented`) closes it.
  await render(
    <Reply toggles={[]}>
      <div
        role="region"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) bandEscapes.push(1);
        }}
      >
        <AttachmentTiles attachments={[plan]} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" placement="header" />
      </div>
    </Reply>,
  );
  await openByKeys(plan);
  await act(async () => void keyDown(document.activeElement!, 'Escape'));
  await until(() => menuOf(plan) === null, 'the menu to close');
  expect(bandEscapes).toEqual([]);
  // The same key on the ⋯ itself, the menu closed, is the band's.
  await act(async () => void keyDown(dotsOf(plan)!, 'Escape'));
  expect(bandEscapes).toEqual([1]);
});

test.skipIf(!hasDom)('in coordinator chat the picture keeps the tile menu on a phone, including in a mixed message', async () => {
  const picture = file('att_01K7PPPPPPPPPPPPPPPPPPPPPP', 'release.png', 'image');
  const chat = (files: InboxAttachmentState[]) => (
    <Reply toggles={[]}>
      <AttachmentTiles placement="coordinator" attachments={files} annotationCounts={new Map()} onOpen={() => {}} openIn="tab" />
    </Reply>
  );
  await render(chat([picture]));
  expect(host!.querySelector('.ib-attach-h, .ib-tiles')).toBeNull();
  const more = host!.querySelector<HTMLButtonElement>('.ib-gal-w [data-open-in-more]')!;
  await act(async () => more.click());
  await until(() => !!menuOf(picture), 'the picture menu');
  const items = labelsOf(menuOf(picture)!);
  expect(items).toContain('Download');
  expect(items).toContain('Copy image');
  expect(items).toContain('Copy path');
  expect(items).toContain('Add to your reply');
  await closeMenu(picture);
  await act(async () => root!.render(chat([picture, plan])));
  expect(host!.querySelectorAll('.ib-gal-item')).toHaveLength(1);
  expect(host!.querySelectorAll('.ib-att-t')).toHaveLength(1);
  expect(dotsOf(plan)).not.toBeNull();
  expect(dotsOf(picture)).toBeNull();
});
