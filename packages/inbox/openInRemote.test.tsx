/**
 * "Open in" for a file of a thread on another linked machine
 * (docs/agent-guides/inbox-machines.md: Open in stays on this computer). The
 * file is on that machine's disk: this computer's editors, Default app and
 * Finder cannot open it, so none of them is offered. What works stays: Copy
 * path (that machine's path, for a shell there), a page's or an image's new
 * tab through the forward, and Download. The pane's header is a plain Copy
 * path button when that is all there is, the split button when a page or an
 * image adds its tab. This computer's own file keeps its whole list.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { OpenInControl } = (hasDom ? await import('./components/OpenIn') : {}) as typeof import('./components/OpenIn');
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');
const { rememberMachine, resetMachineRoutes, setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');

const SELF = 'ibx_01K7SSSSSSSSSSSSSSSSSSSSSS';
const OTHER = 'ibx_01K7MMMMMMMMMMMMMMMMMMMMMM';

function file(id: string, name: string, kind: string, extra: Partial<InboxAttachmentState> = {}): InboxAttachmentState {
  return {
    id,
    name,
    path: `/work/shop/${name}`,
    kind: kind as InboxAttachmentState['kind'],
    named_path: null,
    sent_sha256: 'a'.repeat(64),
    size: 1000,
    sent_at: '2026-10-10T10:42:00.000Z',
    sent_mtime: '2026-10-10T10:42:00.000Z',
    message_id: 'msg_01K7M1MMMMMMMMMMMMMMMMMMMM',
    changed_since_sent: false,
    unavailable: null,
    current: { sha256: 'a'.repeat(64), size: 1000, mtime: '2026-10-10T10:42:00.000Z' },
    ...extra,
  };
}

/** This computer's files. */
const page = file('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'checkout.html', 'html');
const plan = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'plan.md', 'markdown');
/** The linked machine's files. */
const farPage = file('att_01K7DDDDDDDDDDDDDDDDDDDDDD', 'pricing.html', 'html');
const farPlan = file('att_01K7EEEEEEEEEEEEEEEEEEEEEE', 'notes.md', 'markdown');
const farShot = file('att_01K7FFFFFFFFFFFFFFFFFFFFFF', 'shot.png', 'image', { media_type: 'image/png', width: 1280, height: 800 });

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
let asked: string[] = [];

beforeEach(() => {
  asked = [];
  setSelfMachine(SELF);
  rememberMachine([farPage.id, farPlan.id, farShot.id], OTHER);
  // This computer's app list answers for "Open in"; nothing else is read here.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.includes('/open-in/apps')) {
      return Response.json({ available: true, platform: 'mac', apps: [{ id: 'vscode', label: 'VS Code', kind: 'editor', icon: 'vscode' }, { id: 'reveal', label: 'Finder', kind: 'file-manager', icon: 'finder' }] });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  resetMachineRoutes();
});

async function render(node: React.ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 60; i += 1) {
    if (check()) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function unmount() {
  act(() => root!.unmount());
  host!.remove();
  root = null;
  host = null;
}

const itemsIn = (menu: ParentNode) => [...menu.querySelectorAll<HTMLElement>('[data-open-in-item]')].map((item) => item.dataset.openInItem);
const labelsOf = (menu: ParentNode) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent);

test.skipIf(!hasDom)("the pane's header: this computer's page has the whole list; the linked machine's page and image a new tab and Copy path, its Markdown file a plain Copy path button", async () => {
  // This computer's page: the split button, Browser first, then the apps and Copy path.
  await render(<OpenInControl attachment={page} version="current" surface="apps" label />);
  await until(() => host!.querySelector('[data-open-in-caret]') !== null, 'the split button');
  expect(host!.querySelector<HTMLAnchorElement>('a[data-open-in-primary="browser"]')!.getAttribute('href')).toBe(`/api/inbox/attachments/${page.id}/page`);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-caret]')!.click());
  await until(() => document.querySelector(`[data-open-in-menu="${page.id}"]`) !== null, 'the list');
  expect(itemsIn(document.querySelector(`[data-open-in-menu="${page.id}"]`)!)).toEqual(['browser', 'vscode', 'reveal', 'copy-path']);
  await unmount();

  // The linked machine's page: the split button, its new tab through the forward, then Copy path (no app list read).
  asked = [];
  await render(<OpenInControl attachment={farPage} version="current" surface="apps" label />);
  await until(() => host!.querySelector('[data-open-in-caret]') !== null, "the page's split button");
  expect(host!.querySelector<HTMLAnchorElement>('a[data-open-in-primary="browser"]')!.getAttribute('href')).toBe(`/api/inbox/m/${OTHER}/attachments/${farPage.id}/page`);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-caret]')!.click());
  await until(() => document.querySelector(`[data-open-in-menu="${farPage.id}"]`) !== null, "the page's list");
  expect(itemsIn(document.querySelector(`[data-open-in-menu="${farPage.id}"]`)!)).toEqual(['browser', 'copy-path']);
  expect(asked.filter((url) => url.includes('/open-in/apps'))).toEqual([]);
  await unmount();

  // On a phone: the page's new-tab icon, through the forward.
  await render(<OpenInControl attachment={farPage} version="sent" surface="tab" label big />);
  await until(() => host!.querySelector('[data-open-in-tab]') !== null, 'the new-tab icon');
  expect(host!.querySelector<HTMLAnchorElement>('a[data-open-in-tab]')!.getAttribute('href')).toBe(`/api/inbox/m/${OTHER}/attachments/${farPage.id}/page?version=sent`);
  await unmount();

  // Through the tailnet: the page's new tab and Copy path, as a linked machine's file shows them (no app list read).
  asked = [];
  await render(<OpenInControl attachment={farPage} version="sent" surface="tab" label />);
  await until(() => host!.querySelector('[data-open-in-caret]') !== null, "the tailnet's split button");
  expect(host!.querySelector<HTMLAnchorElement>('a[data-open-in-primary="browser"]')!.getAttribute('href')).toBe(`/api/inbox/m/${OTHER}/attachments/${farPage.id}/page?version=sent`);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-caret]')!.click());
  await until(() => document.querySelector(`[data-open-in-menu="${farPage.id}"]`) !== null, "the tailnet's list");
  expect(itemsIn(document.querySelector(`[data-open-in-menu="${farPage.id}"]`)!)).toEqual(['browser', 'copy-path']);
  expect(asked.filter((url) => url.includes('/open-in/apps'))).toEqual([]);
  await unmount();

  // The linked machine's Markdown file: Copy path alone, as a plain button (no list, no link, no app list read).
  await render(<OpenInControl attachment={farPlan} version="current" surface="apps" label />);
  await until(() => host!.querySelector('[data-open-in-copy-path]') !== null, 'the Copy path button');
  expect(host!.querySelector('[data-open-in-caret]')).toBeNull();
  expect(host!.querySelector('[data-open-in-tab]')).toBeNull();
  expect(host!.querySelector('a')).toBeNull();
  expect(asked.filter((url) => url.includes('/open-in/apps'))).toEqual([]);
  // It copies that machine's path.
  const copied: string[] = [];
  const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  try {
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-copy-path]')!.click());
    await until(() => copied.length === 1, 'the copy');
  } finally {
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
  expect(copied).toEqual([farPlan.path]);
  await unmount();

  // The linked machine's image: two actions, the split button: its new tab through the forward, then Copy path.
  await render(<OpenInControl attachment={farShot} version="current" surface="apps" label />);
  await until(() => host!.querySelector('[data-open-in-caret]') !== null, 'the split button');
  expect(host!.querySelector<HTMLAnchorElement>('a[data-open-in-primary="browser"]')!.getAttribute('href')).toBe(`/api/inbox/m/${OTHER}/attachments/${farShot.id}/image`);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-caret]')!.click());
  await until(() => document.querySelector(`[data-open-in-menu="${farShot.id}"]`) !== null, 'the list');
  expect(itemsIn(document.querySelector(`[data-open-in-menu="${farShot.id}"]`)!)).toEqual(['browser', 'copy-path']);
  expect(asked.filter((url) => url.includes('/open-in/apps'))).toEqual([]);
});

test.skipIf(!hasDom)("a tile's ⋯: the linked machine's file keeps Open as, Download and Copy path, with no apps; this computer's keeps them", async () => {
  await render(<AttachmentTiles attachments={[plan, farPlan]} annotationCounts={new Map()} onOpen={() => {}} onOpenAs={() => {}} openIn="apps" />);
  const open = async (attachment: InboxAttachmentState) => {
    await until(() => host!.querySelector(`button[data-open-in-more="${attachment.id}"]`) !== null, `${attachment.name}'s ⋯`);
    await act(async () => host!.querySelector<HTMLButtonElement>(`button[data-open-in-more="${attachment.id}"]`)!.click());
    await until(() => document.querySelector(`[data-open-in-menu="${attachment.id}"]:not([data-tile-context]) [data-tile-download]`) !== null, `${attachment.name}'s menu`);
    return document.querySelector<HTMLElement>(`[data-open-in-menu="${attachment.id}"]:not([data-tile-context])`)!;
  };
  const close = async (attachment: InboxAttachmentState) => {
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await until(() => document.querySelector(`[data-open-in-menu="${attachment.id}"]:not([data-tile-context])`) === null, `${attachment.name}'s menu to close`);
  };

  const far = await open(farPlan);
  expect(labelsOf(far)).toEqual(['Download', 'Open side by side', 'Open full screen', 'Copy path']);
  expect(itemsIn(far)).toEqual(['copy-path']);
  // Download still works across machines: through the forward.
  expect(far.querySelector<HTMLAnchorElement>('[data-tile-download]')!.getAttribute('href')).toBe(`/api/inbox/m/${OTHER}/attachments/${farPlan.id}/download`);
  await close(farPlan);

  const here = await open(plan);
  await until(() => here.querySelector('[data-open-in-item="vscode"]') !== null, 'the apps in the list');
  expect(labelsOf(here)).toEqual(['Download', 'Open side by side', 'Open full screen', 'VS Code', 'Default app', 'Finder', 'Copy path']);
});

test.skipIf(!hasDom)("over the tailnet this computer's file has Copy path too (no server call), and a phone's full screen ⋯ lists it", async () => {
  const { FullScreenMore } = await import('./components/OpenIn');
  const copied: string[] = [];
  const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  try {
    // A Markdown file over the tailnet: no new tab, so Copy path alone, as a plain button; the app list is never read.
    await render(<OpenInControl attachment={plan} version="current" surface="tab" label />);
    await until(() => host!.querySelector('[data-open-in-copy-path]') !== null, 'the Copy path button');
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-copy-path]')!.click());
    await until(() => copied.length === 1, 'the copy');
    expect(copied).toEqual([plan.path]);
    await unmount();

    // Full screen on a phone: its ⋯ has the new tab, then Copy path, then Download.
    await render(<FullScreenMore attachment={page} version="current" surface="tab" phone open onOpenChange={() => {}} versionAction={null} />);
    await until(() => document.querySelector(`[data-full-view-menu="${page.id}"] [data-open-in-item="copy-path"]`) !== null, "the ⋯'s Copy path");
    const menu = document.querySelector<HTMLElement>(`[data-full-view-menu="${page.id}"]`)!;
    expect(labelsOf(menu)).toEqual(['Open in new tab', 'Copy path', 'Download']);
    await act(async () => menu.querySelector<HTMLElement>('[data-open-in-item="copy-path"]')!.click());
    await until(() => copied.length === 2, 'the second copy');
    expect(copied[1]).toBe(page.path);
  } finally {
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
  expect(asked.filter((url) => url.includes('/open-in/'))).toEqual([]);
});

test.skipIf(!hasDom)("a file a linked machine's thread names: asked on that machine, Copy path alone with its path there; this computer's thread keeps its list", async () => {
  const { OpenInFile } = await import('./components/OpenIn');
  const FAR_THREAD = 'msg_01K7FARTHREAD000000000001';
  const HERE_THREAD = 'msg_01K7HERETHREAD00000000001';
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio' },
    { id: OTHER, name: 'MacBook', marks: ['linked-reads'], list_cursor: 1, state: 'online' },
  ]);
  rememberMachine([FAR_THREAD], OTHER);
  const posted: string[] = [];
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') posted.push(url);
    if (url.includes('/open-in/file?')) asked.push(url);
    if (url.startsWith(`/api/inbox/m/${OTHER}/open-in/file?`)) return Response.json({ found: true, path: '/Users/ada/shop/src/retry.ts', kind: 'code' });
    if (url.startsWith('/api/inbox/open-in/file?')) return Response.json({ found: true, path: '/work/shop/src/retry.ts', kind: 'code' });
    return stubbed(input, init);
  }) as typeof fetch;
  const copied: string[] = [];
  const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  try {
    await render(<OpenInFile scope={{ thread: FAR_THREAD, message: FAR_THREAD }} path="src/retry.ts" label />);
    await until(() => host!.querySelector('[data-open-in-copy-path]') !== null, 'the Copy path button');
    const check = asked.find((url) => url.includes('/open-in/file?'))!;
    expect(new URL(check, 'http://x').pathname).toBe(`/api/inbox/m/${OTHER}/open-in/file`);
    // No app here can open a file on that machine's disk: no split button, no list.
    expect(host!.querySelector('[data-open-in-caret]')).toBeNull();
    expect(host!.querySelector('[data-open-in-primary]')).toBeNull();
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-copy-path]')!.click());
    await until(() => copied.length === 1, 'the copy');
    expect(copied).toEqual(['/Users/ada/shop/src/retry.ts']);
    expect(posted).toEqual([]);
    await unmount();

    // This computer's thread: asked here, and the split button with this computer's apps.
    asked = [];
    await render(<OpenInFile scope={{ thread: HERE_THREAD, message: HERE_THREAD }} path="src/retry.ts" label />);
    await until(() => host!.querySelector('[data-open-in-caret]') !== null, 'the split button');
    expect(new URL(asked.find((url) => url.includes('/open-in/file?'))!, 'http://x').pathname).toBe('/api/inbox/open-in/file');
  } finally {
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
});

/** A file a linked machine's thread names, answered there once `ready()` says so (a 503 before, as while it is away). */
function farFileCheck(ready: () => boolean) {
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`/api/inbox/m/${OTHER}/open-in/file?`)) {
      return ready() ? Response.json({ found: true, path: '/Users/ada/shop/src/berth.ts', kind: 'code' }) : Response.json({ error: 'MacBook cannot be reached now.', code: 'machine_offline' }, { status: 503 });
    }
    if (url.startsWith('/api/inbox/open-in/file?')) return Response.json({ found: false });
    return stubbed(input, init);
  }) as typeof fetch;
}

const macBook = (marks: string[], state: string) => [
  { id: SELF, self: true, name: 'Studio' },
  { id: OTHER, name: 'MacBook', marks, list_cursor: 1, state },
];

test.skipIf(!hasDom)("a linked machine's file drawn before its list says it serves these reads gets its Copy path once it does", async () => {
  const { OpenInFile } = await import('./components/OpenIn');
  const FAR_THREAD = 'msg_01K7FARTHREAD000000000002';
  setSelfMachine(SELF, macBook([], 'online'));
  rememberMachine([FAR_THREAD], OTHER);
  farFileCheck(() => true);
  await render(<OpenInFile scope={{ thread: FAR_THREAD, message: FAR_THREAD }} path="src/berth.ts" />);
  for (let i = 0; i < 10; i += 1) await settle();
  expect(host!.querySelector('[data-open-in-copy-path]')).toBeNull();
  // The merged list now says MacBook serves these reads: asked there, with no redraw from outside.
  await act(async () => setSelfMachine(SELF, macBook(['linked-reads'], 'online')));
  await until(() => host!.querySelector('[data-open-in-copy-path]') !== null, 'the Copy path button');
});

test.skipIf(!hasDom)("a linked machine's file asked while it is away gets its Copy path when it is back", async () => {
  const { OpenInFile } = await import('./components/OpenIn');
  const FAR_THREAD = 'msg_01K7FARTHREAD000000000003';
  let back = false;
  setSelfMachine(SELF, macBook(['linked-reads'], 'offline'));
  rememberMachine([FAR_THREAD], OTHER);
  farFileCheck(() => back);
  await render(<OpenInFile scope={{ thread: FAR_THREAD, message: FAR_THREAD }} path="src/berth.ts" />);
  for (let i = 0; i < 10; i += 1) await settle();
  expect(host!.querySelector('[data-open-in-copy-path]')).toBeNull();
  back = true;
  await act(async () => setSelfMachine(SELF, macBook(['linked-reads'], 'online')));
  await until(() => host!.querySelector('[data-open-in-copy-path]') !== null, 'the Copy path button');
});

test.skipIf(!hasDom)('the first press on a Large card opens its linked file menu without replacing the tile', async () => {
  const { ArtifactsView } = await import('./components/ArtifactsView');
  const { ArtifactSizeContext } = await import('./components/ArtifactSize');
  await render(
    <ArtifactSizeContext.Provider value="large">
      <ArtifactsView
        artifacts={[{ type: 'file', attachment: farShot, messageId: farShot.message_id, at: farShot.sent_at, sender: 'Studio', sentAt: '10:42 AM', fromPerson: false, host: 'claude-code', inline: false, alsoIds: [] }]}
        openId={null} openIn="apps" annotationCounts={new Map()} onOpen={() => {}} onOpenGuide={() => {}}
      />
    </ArtifactSizeContext.Provider>,
  );
  const tile = () => host!.querySelector('[data-artifact-tile]');
  const before = tile();
  expect(before?.getAttribute('aria-label')).toContain('shot.png');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-open-in-more]')!.click());
  const download = () => document.querySelector<HTMLAnchorElement>(`[data-open-in-menu="${farShot.id}"] [data-tile-download]`);
  await until(() => !!download(), 'the grid menu on first press');
  expect(download()?.getAttribute('href')).toContain(`/m/${OTHER}/attachments/${farShot.id}/download`);
  expect(tile() === before).toBe(true);
});

test.skipIf(!hasDom)('an older linked Inbox only gets supported thumbnail widths', async () => {
  const { artifactImageUrl } = await import('./images');
  const url = `/api/inbox/m/${OTHER}/attachments/${farShot.id}/image?version=sent`;
  setSelfMachine(SELF, macBook([], 'online'));
  expect(artifactImageUrl(url, 1280, 'standard', farShot.id)).toBe(url + '&w=800');
  setSelfMachine(SELF, macBook(['artifact-thumbnails'], 'online'));
  expect(artifactImageUrl(url, 1280, 'standard', farShot.id)).toBe(url + '&w=320');
});

test.skipIf(!hasDom)('Mini reuses cells, defers new pictures until settling and mounts file actions on focus', async () => {
  const { ArtifactsView } = await import('./components/ArtifactsView');
  const { ArtifactSizeContext } = await import('./components/ArtifactSize');
  const artifacts = Array.from({ length: 3000 }, (_, i) => ({
    type: 'file' as const, attachment: { ...farShot, id: 'att_' + i, name: i + '.png' }, messageId: farShot.message_id,
    at: farShot.sent_at, sender: 'Studio', sentAt: '10:42 AM', fromPerson: false, host: 'claude-code' as const, inline: false, alsoIds: [],
  }));
  const rect = Element.prototype.getBoundingClientRect;
  try {
    await render(<div className="ib-artbody" />);
    const body = host!.firstElementChild as HTMLElement;
    Object.defineProperty(body, 'clientHeight', { value: 400 });
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches('li[aria-hidden]')) return new DOMRect(0, 0, 100, 100);
      if (this.matches('.ib-art-grid')) return new DOMRect(0, -body.scrollTop, 500, 0);
      return rect.call(this);
    };
    act(() => root!.render(
      <div className="ib-artbody">
        <style>{'.ib-art-grid { grid-template-columns: 100px 100px 100px 100px 100px; row-gap: 0px }'}</style>
        <ArtifactSizeContext.Provider value="mini">
          <ArtifactsView artifacts={artifacts} openId={null} openIn="apps" annotationCounts={new Map()} onOpen={() => {}} onOpenGuide={() => {}} />
        </ArtifactSizeContext.Provider>
      </div>
    ));
    const tiles = () => [...body.querySelectorAll<HTMLButtonElement>('[data-artifact-tile]')];
    const first = tiles();
    expect(first.length).toBeLessThan(31);
    expect(body.querySelector('[data-open-in-more]')).toBeNull();
    expect(first[0]!.querySelector('img')?.getAttribute('src')).toContain('w=128');
    const image = first[0]!.querySelector('img');
    act(() => {
      body.scrollTop = 5000;
      body.dispatchEvent(new Event('scroll'));
    });
    const next = tiles()[0]!;
    expect(first.includes(next)).toBe(true);
    expect(next.closest('li')?.getAttribute('aria-posinset')).toBe('251');
    expect(next.querySelector('img') === image).toBe(true);
    expect(next.querySelector('img')?.hasAttribute('src')).toBe(false);
    await act(async () => { await Bun.sleep(160); });
    expect(next.querySelector('img')!.getAttribute('src')).toContain(next.dataset.artifactTile!);
    act(() => next.focus());
    expect(body.querySelectorAll('[data-open-in-more]').length).toBe(1);
    expect(document.activeElement === next).toBe(true);
    act(() => {
      body.scrollTop = 10000;
      body.dispatchEvent(new Event('scroll'));
    });
    expect(document.activeElement === next).toBe(true);
    expect(next.closest('li')?.getAttribute('aria-posinset')).toBe('251');
  } finally {
    Element.prototype.getBoundingClientRect = rect;
  }
});

test.skipIf(!hasDom)('Mini keeps a linked video still and its menu on the owning Inbox, with no video player even on an older peer', async () => {
  const { ArtifactsView } = await import('./components/ArtifactsView');
  const { ArtifactSizeContext } = await import('./components/ArtifactSize');
  const film = file('att_01K7GGGGGGGGGGGGGGGGGGGGGG', 'tour.webm', 'video', { duration_ms: 42000 });
  rememberMachine([film.id], OTHER);
  const grid = () => (
    <ArtifactSizeContext.Provider value="mini">
      <ArtifactsView
        artifacts={[{ type: 'file', attachment: film, messageId: film.message_id, at: film.sent_at, sender: 'Studio', sentAt: '10:42 AM', fromPerson: false, host: 'claude-code', inline: false, alsoIds: [] }]}
        openId={null} openIn="apps" annotationCounts={new Map()} onOpen={() => {}} onOpenGuide={() => {}}
      />
    </ArtifactSizeContext.Provider>
  );
  setSelfMachine(SELF, macBook([], 'online'));
  await render(grid());
  const tile = host!.querySelector<HTMLButtonElement>('[data-artifact-tile]')!;
  expect(tile.dataset.badge).toContain('0:42');
  expect(host!.querySelector('video, img[src], [data-open-in-more]')).toBeNull();
  setSelfMachine(SELF, macBook(['artifact-previews'], 'online'));
  await act(async () => root!.render(grid()));
  const src = tile.querySelector('img')?.getAttribute('src');
  expect(src).toContain(`/m/${OTHER}/attachments/${film.id}/image?`);
  expect(src).toContain('poster=1&w=128');
  expect(host!.querySelector('video')).toBeNull();
  await act(async () => { tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); });
  const download = () => document.querySelector<HTMLAnchorElement>(`[data-open-in-menu="${film.id}"] [data-tile-download]`);
  await until(() => !!download(), 'the right-click menu of an untouched Mini card');
  expect(download()?.getAttribute('href')).toContain(`/m/${OTHER}/attachments/${film.id}/download`);
  expect(host!.querySelector('[data-artifact-tile]') === tile).toBe(true);
});
