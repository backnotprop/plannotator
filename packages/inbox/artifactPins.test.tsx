/**
 * Artifact pins in the window (approval "inbox-artifact-stars"; the word is Pin). DOM-gated (DOM_TESTS=1).
 * What would regress: the thread grid's Pinned group (its order, the newest pin first; "Everything else" after it;
 * the grid as it always was with nothing pinned in this thread), a card's pin and the viewer's pin not saving on the
 * server or not showing at once, a refused pin staying shown or unsaid, and the Wall's filters not reaching its read; on a
 * linked machine's thread, the pin missing (or offered by an older machine that would refuse it), the press going to
 * this machine instead of the thread's, its answer wiping this machine's pins, and a held press lost or unsaid.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxArtifactPin, InboxArtifactRow, InboxArtifactsPage } from '@plannotator/core/inbox-artifact-pins';
import type { GuideArtifact } from './artifacts';

const hasDom = typeof document !== 'undefined';
const { ArtifactsView } = (hasDom ? await import('./components/ArtifactsView') : {}) as typeof import('./components/ArtifactsView');
const { ArtifactPinButton } = (hasDom ? await import('./components/ArtifactPinButton') : {}) as typeof import('./components/ArtifactPinButton');
const { FullScreenMore } = (hasDom ? await import('./components/OpenIn') : {}) as typeof import('./components/OpenIn');
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');
const { ArtifactsWall } =(hasDom ? await import('./components/ArtifactsWall') : {}) as typeof import('./components/ArtifactsWall');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { readArtifactPins, resetArtifactPinsForTest, sayArtifactPin } =(hasDom ? await import('./artifactPins') : {}) as typeof import('./artifactPins');
const { errorToast } = (hasDom ? await import('./toastError') : {}) as typeof import('./toastError');
const { rememberMachine, resetMachineRoutes, setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');

const THREAD = 'msg_01M6XV5A40WH334FPF7KQQH5S5';
const OTHER = 'msg_01M6XV5A3QFRSQX5MXKS88YFED';

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** The server's pins, and what each POST asked. */
let serverPins: InboxArtifactPin[] = [];
let posts: { thread_id: string; key: string; pinned: boolean }[] = [];
let refuse = false;
/** What a refusal says; the default is a file no longer in its thread. */
let refusal = { error: 'No.', code: 'artifact_not_found' };
/** Every URL a POST went to; `held`: a linked machine's door is away, so this Inbox holds the write (202). */
let postedTo: string[] = [];
let held = false;

beforeEach(() => {
  if (!hasDom) return;
  serverPins = [];
  posts = [];
  refuse = false;
  refusal = { error: 'No.', code: 'artifact_not_found' };
  postedTo = [];
  held = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!/^\/api\/inbox\/(?:m\/ibx_[0-9A-Z]{26}\/)?artifact-pins/.test(url)) return new Response('{}', { status: 404 });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { thread_id: string; key: string; pinned: boolean };
      posts.push({ thread_id: body.thread_id, key: body.key, pinned: body.pinned });
      postedTo.push(url);
      if (held) {
        const outbox = { key: 'k1', machine: MAC, route: 'artifact-pins', state: 'queued', queued_at: '2026-11-20T10:00:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false };
        return new Response(JSON.stringify({ outbox, machine: { id: MAC, name: 'MacBook', state: 'offline' } }), { status: 202, headers: { 'Content-Type': 'application/json' } });
      }
      if (refuse) return new Response(JSON.stringify(refusal), { status: 404 });
      serverPins = body.pinned ? [...serverPins.filter((p) => p.key !== body.key), { key: body.key, thread_id: body.thread_id, pinned_at: '2026-11-08T12:00:00.000Z' }] : serverPins.filter((p) => p.key !== body.key);
    }
    return new Response(JSON.stringify({ pins: serverPins }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetArtifactPinsForTest();
  resetMachineRoutes();
});

function mount(node: React.ReactNode): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));

function guide(i: number): GuideArtifact {
  return {
    type: 'guide',
    messageId: `msg_${i}`,
    sender: 'Claude Code',
    sentAt: '11:05 AM',
    at: `2026-11-07T11:0${i}:00.000Z`,
    fromPerson: false,
    host: 'claude-code',
    guide: { sha256: String(i).repeat(64).slice(0, 64), input_sha256: 'a'.repeat(64), bytes: 10, title: `Guide ${i}`, sections: 1, files: 1, additions: 1, deletions: 0 } as GuideArtifact['guide'],
  };
}
const pin = (i: number, thread = THREAD, at = i): InboxArtifactPin => ({ key: `guide:msg_${i}`, thread_id: thread, pinned_at: `2026-11-08T10:0${at}:00.000Z` });

function grid() {
  return mount(<ArtifactsView threadId={THREAD} artifacts={[0, 1, 2, 3, 4].map(guide)} annotationCounts={new Map()} openId={null} onOpen={() => {}} onOpenGuide={() => {}} />);
}
const tilesIn = (el: Element, selector: string) => [...el.querySelectorAll<HTMLElement>(`${selector} [data-artifact-tile]`)].map((t) => t.getAttribute('data-artifact-tile'));

test.skipIf(!hasDom)('the Pinned group comes first, the newest pin first; Everything else keeps the grid order', () => {
  // Pinned guide 1, then guide 3 (pin order); this thread's only.
  resetArtifactPinsForTest([pin(1), pin(3), pin(2, OTHER)]);
  const el = grid();
  expect(el.querySelector('[data-artifacts-group="pinned"] h3')?.textContent).toBe('Pinned2');
  expect(tilesIn(el, '[data-artifacts-group="pinned"]')).toEqual(['guide:msg_3', 'guide:msg_1']);
  expect(el.querySelector('[data-artifacts-group="rest"] h3')?.textContent).toBe('Everything else');
  expect(tilesIn(el, '[data-artifacts-group="rest"]')).toEqual(['guide:msg_4', 'guide:msg_2', 'guide:msg_0']);
  expect(el.querySelector('.ib-art-pinned')?.getAttribute('aria-label')).toBe('2 pinned artifacts');
});

test.skipIf(!hasDom)('with nothing pinned in this thread the grid is one list, as before', () => {
  resetArtifactPinsForTest([pin(1, OTHER)]);
  const el = grid();
  expect(el.querySelector('[data-artifacts-group]')).toBeNull();
  expect(el.querySelectorAll('ul.ib-art-grid').length).toBe(1);
  expect(tilesIn(el, 'ul.ib-art-grid')).toEqual(['guide:msg_4', 'guide:msg_3', 'guide:msg_2', 'guide:msg_1', 'guide:msg_0']);
  // The tour's grid (no thread) has no pins at all.
  act(() => root!.render(<ArtifactsView artifacts={[0, 1].map(guide)} annotationCounts={new Map()} openId={null} onOpen={() => {}} onOpenGuide={() => {}} />));
  expect(el.querySelector('[data-artifact-pin]')).toBeNull();
});

test.skipIf(!hasDom)('a card’s pin saves on the server and moves the card at once; Unpin moves it back', async () => {
  resetArtifactPinsForTest([]);
  const el = grid();
  let opened = 0;
  act(() => root!.render(<ArtifactsView threadId={THREAD} artifacts={[0, 1, 2].map(guide)} annotationCounts={new Map()} openId={null} onOpen={() => {}} onOpenGuide={() => (opened += 1)} />));
  const button = el.querySelector<HTMLButtonElement>('[data-artifact-pin="guide:msg_1"]')!;
  expect(button.getAttribute('aria-label')).toBe('Pin Guide 1');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  act(() => button.click());
  // Shown at once, before the server answers; the tile under the pin did not open.
  expect(tilesIn(el, '[data-artifacts-group="pinned"]')).toEqual(['guide:msg_1']);
  expect(opened).toBe(0);
  await settle();
  expect(posts).toEqual([{ thread_id: THREAD, key: 'guide:msg_1', pinned: true }]);
  const unpin = el.querySelector<HTMLButtonElement>('[data-artifacts-group="pinned"] [data-artifact-pin="guide:msg_1"]')!;
  expect(unpin.getAttribute('aria-label')).toBe('Unpin Guide 1');
  expect(unpin.getAttribute('aria-pressed')).toBe('true');
  act(() => unpin.click());
  await settle();
  expect(posts.at(-1)).toEqual({ thread_id: THREAD, key: 'guide:msg_1', pinned: false });
  expect(el.querySelector('[data-artifacts-group]')).toBeNull();
});

/** What App's pin toast shows (the refused-save toast, as for saved emoji), while `run` runs. */
async function toastsOf(run: () => Promise<void>): Promise<{ icon?: string; lead: string }[]> {
  const shown: { icon?: string; lead: string }[] = [];
  const stop = sayArtifactPin((cause) => shown.push(errorToast(cause, 'The pin did not change.', { gone: 'This file is no longer in its thread. The pin did not change.', plain: true })));
  try {
    await run();
  } finally {
    stop();
  }
  return shown;
}

test.skipIf(!hasDom)('a pin the server refuses is taken back and the toast says why', async () => {
  resetArtifactPinsForTest([]);
  refuse = true;
  const shown = await toastsOf(async () => {
    const el = grid();
    act(() => el.querySelector<HTMLButtonElement>('[data-artifact-pin="guide:msg_2"]')!.click());
    expect(el.querySelector('[data-artifacts-group="pinned"]')).not.toBeNull();
    await settle();
    expect(el.querySelector('[data-artifacts-group]')).toBeNull();
  });
  expect(shown.map(({ icon, lead }) => ({ icon, lead }))).toEqual([{ icon: 'warn', lead: 'This file is no longer in its thread. The pin did not change.' }]);
});

test.skipIf(!hasDom)('a refusal worded with ids and a path shows none of them, only the plain words', async () => {
  resetArtifactPinsForTest([]);
  refuse = true;
  refusal = { error: 'Cannot pin att_01K7GGGGGGGGGGGGGGGGGGGGGG in msg_01M6XV5A40WH334FPF7KQQH5S5 (/Users/charlie/harbor/shot.png).', code: 'validation_error' };
  const shown = await toastsOf(async () => {
    const el = grid();
    act(() => el.querySelector<HTMLButtonElement>('[data-artifact-pin="guide:msg_2"]')!.click());
    await settle();
  });
  expect(shown.map(({ icon, lead }) => ({ icon, lead }))).toEqual([{ icon: 'warn', lead: 'The pin did not change.' }]);
});

test.skipIf(!hasDom)('the viewer bar’s pin reads and saves the same pins as the grid', async () => {
  resetArtifactPinsForTest([{ key: 'att_shot', thread_id: THREAD, pinned_at: '2026-11-08T10:00:00.000Z' }]);
  const el = mount(<ArtifactPinButton threadId={THREAD} artifactKey="att_shot" name="shot.png" surface="bar" />);
  const button = el.querySelector<HTMLButtonElement>('[data-artifact-pin]')!;
  expect(button.getAttribute('aria-label')).toBe('Unpin shot.png');
  act(() => button.click());
  await settle();
  expect(posts).toEqual([{ thread_id: THREAD, key: 'att_shot', pinned: false }]);
  expect(button.getAttribute('aria-label')).toBe('Pin shot.png');
});

// A phone's HTML page has no room in its bar for the pin (320 px, the reply's pill or card on the row): Pin /
// Unpin is the first item of full screen's ⋯ there, saving the same pins as the bar's button.
test.skipIf(!hasDom)('full screen’s ⋯ holds Pin / Unpin when the pane hands it the pin, and saves it', async () => {
  resetArtifactPinsForTest([]);
  const attachment = { id: 'att_page', name: 'report.html', kind: 'html', sent_sha256: 'a'.repeat(64), current: null } as unknown as import('@plannotator/core/inbox-types').InboxAttachmentState;
  const menu = (pinned: { threadId: string; key: string; name: string } | null) => (
    <FullScreenMore attachment={attachment} version="sent" phone open onOpenChange={() => {}} versionAction={null} pin={pinned} />
  );
  mount(menu({ threadId: THREAD, key: 'att_page', name: 'report.html' }));
  await settle();
  const item = () => document.querySelector<HTMLElement>('[data-artifact-pin-item="att_page"]');
  expect(item()?.textContent).toBe('Pin');
  expect(item()?.getAttribute('aria-label')).toBe('Pin report.html');
  act(() => item()!.click());
  await settle();
  expect(posts).toEqual([{ thread_id: THREAD, key: 'att_page', pinned: true }]);
  // Without the pin (the bar draws it): no item.
  act(() => root!.render(menu(null)));
  await settle();
  expect(item()).toBeNull();
  expect(document.querySelector('[data-attachment-download]')).not.toBeNull();
});

// The tile's menu (right-click, and the ⋯ on this computer) holds the viewer's Pin / Unpin beside Download.
test.skipIf(!hasDom)('a tile’s menu holds Pin beside Download, saves it, and says Unpin once pinned', async () => {
  resetArtifactPinsForTest([]);
  const attachment = { id: 'att_plan', name: 'plan.md', path: '/work/plan.md', kind: 'markdown', sent_sha256: 'a'.repeat(64), size: 10, message_id: 'msg_1', current: { sha256: 'a'.repeat(64), size: 10, mtime: '2026-11-08T10:00:00.000Z' } } as unknown as import('@plannotator/core/inbox-types').InboxAttachmentState;
  const el = mount(<AttachmentTiles attachments={[attachment]} annotationCounts={new Map()} onOpen={() => {}} pinOf={(a) => ({ threadId: THREAD, key: a.id })} />);
  const menu = () => document.querySelector<HTMLElement>('[data-tile-context]');
  const open = async () => {
    await act(async () => el.querySelector(`[data-attachment-id="${attachment.id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 120 })));
    await settle();
  };
  await open();
  expect([...menu()!.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['Download', 'Pin']);
  const item = () => menu()!.querySelector<HTMLElement>('[data-artifact-pin-item="att_plan"]')!;
  expect(item().getAttribute('aria-label')).toBe('Pin plan.md');
  act(() => item().click());
  await settle();
  expect(posts).toEqual([{ thread_id: THREAD, key: 'att_plan', pinned: true }]);
  if (!menu()) await open();
  expect(item().textContent).toBe('Unpin');
  expect(item().hasAttribute('data-pinned')).toBe(true);
  act(() => item().click());
  await settle();
  expect(posts.at(-1)).toEqual({ thread_id: THREAD, key: 'att_plan', pinned: false });
  // The tour's tiles (no pin handed down): no item.
  act(() => root!.render(<AttachmentTiles attachments={[attachment]} annotationCounts={new Map()} onOpen={() => {}} />));
  await settle();
  if (!menu()) await open();
  expect(menu()!.querySelector('[data-artifact-pin-item]')).toBeNull();
});

function wallRow(i: number, pinned: boolean): InboxArtifactRow {
  return {
    key: `guide:msg_${i}`,
    thread_id: THREAD,
    thread_title: 'Checkout',
    project: { id: 'prj_1', name: 'web-app' },
    message_id: `msg_${i}`,
    at: new Date().toISOString(),
    author: { kind: 'agent', host: 'claude-code', session: 's', name: 'Claude Code' } as InboxArtifactRow['author'],
    type: 'documents',
    attachment: null,
    inline: false,
    guide: guide(i).guide,
    archived: false,
    pinned_at: pinned ? '2026-11-08T10:00:00.000Z' : null,
  };
}

test.skipIf(!hasDom)('the Wall: Pinned, a type chip and Show more reach its read; the empty Pinned page says so', async () => {
  resetArtifactPinsForTest([]);
  const reads: Record<string, unknown>[] = [];
  const read = (async (query: Record<string, unknown>) => {
    // The Key artifacts band has its own read: none here.
    if (query.view === 'key') return { serverSession: 's', artifacts: [], next_cursor: null, total: 0, counts: { all: 0, pinned: 0, types: { images: 0, videos: 0, pages: 0, documents: 0, other: 0 } } };
    reads.push(query);
    const rows = query.pinned ? [] : query.cursor ? [wallRow(3, false)] : [wallRow(1, false), wallRow(2, false)];
    const page: InboxArtifactsPage & { serverSession: string } = { serverSession: 's', artifacts: rows, next_cursor: query.pinned || query.cursor ? null : '2', total: 3, counts: { all: 3, pinned: 0, types: { images: 0, videos: 0, pages: 0, documents: query.pinned ? 0 : 3, other: 0 } } };
    return page;
  }) as unknown as typeof import('./api').inboxApi.artifacts;
  let pinnedNow = false;
  const draw = () => (
    <SidebarProvider>
      <ArtifactsWall pinned={pinnedNow} onPinned={(next) => (pinnedNow = next)} onOpen={() => {}} phone={false} read={read} />
    </SidebarProvider>
  );
  const el = mount(draw());
  await settle();
  expect(reads[0]).toMatchObject({ pinned: false, type: null, archived: false });
  expect(el.querySelectorAll('[data-wall-artifact]').length).toBe(2);
  act(() => el.querySelector<HTMLButtonElement>('.ib-wall-more button')!.click());
  await settle();
  expect(reads.at(-1)).toMatchObject({ cursor: '2' });
  expect(el.querySelectorAll('[data-wall-artifact]').length).toBe(3);
  act(() => el.querySelector<HTMLButtonElement>('[data-wall-type="videos"]')!.click());
  await settle();
  expect(reads.at(-1)).toMatchObject({ type: 'videos', pinned: false });
  act(() => el.querySelector<HTMLButtonElement>('[data-wall-show="pinned"]')!.click());
  expect(pinnedNow).toBe(true);
  act(() => root!.render(draw()));
  await settle();
  expect(reads.at(-1)).toMatchObject({ pinned: true, type: 'videos' });
  expect(el.querySelector('[data-wall-empty] b')?.textContent).toBe('No pinned artifacts yet');
});

test.skipIf(!hasDom)('the Wall: a kind filter with nothing in it on a page that has artifacts shows no first-run words', async () => {
  // Counted as the server counts: All and Pinned under the kind filter, each kind under the view alone.
  const types = { images: 0, videos: 0, pages: 0, documents: 2, other: 0 };
  for (const pinned of [false, true]) {
    resetArtifactPinsForTest([]);
    const read = (async (query: { type?: keyof typeof types | null; view?: string }) => {
      const n = query.type ? types[query.type] : 2;
      return { serverSession: 's', artifacts: n && query.view !== 'key' ? [wallRow(1, pinned), wallRow(2, pinned)] : [], next_cursor: null, total: n, counts: { all: n, pinned: pinned ? n : 0, types } };
    }) as unknown as typeof import('./api').inboxApi.artifacts;
    const el = mount(
      <SidebarProvider>
        <ArtifactsWall pinned={pinned} onPinned={() => {}} onOpen={() => {}} phone={false} read={read} />
      </SidebarProvider>,
    );
    await settle();
    expect(el.querySelectorAll('[data-wall-artifact]').length).toBeGreaterThan(0);
    expect(el.querySelector('[data-wall-empty]')).toBeNull();
    for (const kind of ['images', 'videos', 'pages', 'other']) {
      act(() => el.querySelector<HTMLButtonElement>(`[data-wall-type="${kind}"]`)!.click());
      await settle();
      expect(el.querySelector('[data-wall-empty]')?.getAttribute('data-wall-empty')).toBe('filtered');
      expect(el.querySelector('[data-wall-empty]')?.textContent).toBe('');
      act(() => el.querySelector<HTMLButtonElement>(`[data-wall-type="${kind}"]`)!.click());
      await settle();
    }
    act(() => root?.unmount());
    host?.remove();
  }
});

test.skipIf(!hasDom)('the Wall: a pin landing as a type chip is pressed reloads with the chip, never the filter before it', async () => {
  resetArtifactPinsForTest([]);
  const reads: Record<string, unknown>[] = [];
  const read = (async (query: Record<string, unknown>) => {
    if (query.view === 'key') return { serverSession: 's', artifacts: [], next_cursor: null, total: 0, counts: { all: 0, pinned: 0, types: { images: 0, videos: 0, pages: 0, documents: 0, other: 0 } } };
    reads.push(query);
    const rows = query.type === 'videos' ? [wallRow(1, false)] : [wallRow(1, false), wallRow(2, false), wallRow(3, false)];
    return { serverSession: 's', artifacts: rows, next_cursor: null, total: rows.length, counts: { all: 3, pinned: 0, types: { images: 0, videos: 1, pages: 0, documents: 2, other: 0 } } };
  }) as unknown as typeof import('./api').inboxApi.artifacts;
  const el = mount(
    <SidebarProvider>
      <ArtifactsWall pinned={false} onPinned={() => {}} onOpen={() => {}} phone={false} read={read} />
    </SidebarProvider>,
  );
  await settle();
  expect(reads).toHaveLength(1);
  act(() => resetArtifactPinsForTest([pin(9, OTHER)]));
  act(() => el.querySelector<HTMLButtonElement>('[data-wall-type="videos"]')!.click());
  for (let i = 0; i < 50 && reads.length < 3; i++) await settle();
  expect(reads.map((q) => q.type)).toEqual([null, 'videos', 'videos']);
  await settle();
  expect(el.querySelector('[data-wall-type="videos"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(el.querySelectorAll('[data-wall-artifact]').length).toBe(1);
});

// A linked machine's thread (approval "inbox-linked-marks": one experience across the person's computers): the pin
// lives on that machine, so the press goes there; an older Inbox there offers none until it updates.
const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MAC = `ibx_01K${'0'.repeat(22)}M`;
const MINI = `ibx_01K${'0'.repeat(22)}N`;
const FAR = 'msg_01M6XV5A40WH334FPF7KQQFAR0';
const OLD = 'msg_01M6XV5A40WH334FPF7KQQ01D0';

function linkMachines() {
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio', marks: [] },
    { id: MAC, name: 'MacBook', marks: ['star', 'artifact-pins'], list_cursor: 3, state: 'online' },
    { id: MINI, name: 'Mini', marks: ['star'], list_cursor: 3, state: 'online' },
  ]);
  rememberMachine([FAR, 'att_far'], MAC);
  rememberMachine([OLD, 'att_old'], MINI);
}

test.skipIf(!hasDom)('a linked machine’s thread shows the pin; the press goes to that machine and this machine’s pins stay; an older machine shows none', async () => {
  linkMachines();
  resetArtifactPinsForTest([{ key: 'att_here', thread_id: THREAD, pinned_at: '2026-11-08T10:00:00.000Z' }]);
  const el = mount(
    <>
      <ArtifactPinButton threadId={THREAD} artifactKey="att_here" name="here.png" surface="bar" />
      <ArtifactPinButton threadId={FAR} artifactKey="att_far" name="far.png" surface="bar" />
      <ArtifactPinButton threadId={OLD} artifactKey="att_old" name="old.png" surface="bar" />
    </>,
  );
  const button = (key: string) => el.querySelector<HTMLButtonElement>(`[data-artifact-pin="${key}"]`);
  expect(button('att_old')).toBeNull();
  expect(button('att_far')?.getAttribute('aria-label')).toBe('Pin far.png');
  act(() => button('att_far')!.click());
  await settle();
  expect(postedTo).toEqual([`/api/inbox/m/${MAC}/artifact-pins`]);
  expect(posts).toEqual([{ thread_id: FAR, key: 'att_far', pinned: true }]);
  // MacBook answered with its own pins only: this machine's pin is still shown.
  expect(button('att_far')!.getAttribute('aria-pressed')).toBe('true');
  expect(button('att_here')!.getAttribute('aria-pressed')).toBe('true');
  // Unpin goes there too.
  act(() => button('att_far')!.click());
  await settle();
  expect(postedTo.at(-1)).toBe(`/api/inbox/m/${MAC}/artifact-pins`);
  expect(posts.at(-1)).toEqual({ thread_id: FAR, key: 'att_far', pinned: false });
  expect(button('att_far')!.getAttribute('aria-pressed')).toBe('false');
  expect(button('att_here')!.getAttribute('aria-pressed')).toBe('true');
});

test.skipIf(!hasDom)('MacBook refuses the pin: it is taken back here and the toast says why', async () => {
  linkMachines();
  resetArtifactPinsForTest([]);
  refuse = true;
  const shown = await toastsOf(async () => {
    const el = mount(<ArtifactPinButton threadId={FAR} artifactKey="att_far" name="far.png" surface="wall" />);
    const button = el.querySelector<HTMLButtonElement>('[data-artifact-pin="att_far"]')!;
    act(() => button.click());
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await settle();
    expect(postedTo).toEqual([`/api/inbox/m/${MAC}/artifact-pins`]);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });
  expect(shown.map(({ icon, lead }) => ({ icon, lead }))).toEqual([{ icon: 'warn', lead: 'This file is no longer in its thread. The pin did not change.' }]);
});

test.skipIf(!hasDom)('MacBook asleep: the press is held for it, the clock words say so, and the pin shows once MacBook has it', async () => {
  linkMachines();
  resetArtifactPinsForTest([]);
  held = true;
  const said: string[] = [];
  const stop = sayArtifactPin((cause) => said.push((cause as Error).message));
  try {
    const el = mount(<ArtifactPinButton threadId={FAR} artifactKey="att_far" name="far.png" surface="wall" />);
    const button = el.querySelector<HTMLButtonElement>('[data-artifact-pin="att_far"]')!;
    act(() => button.click());
    await settle();
    expect(postedTo).toEqual([`/api/inbox/m/${MAC}/artifact-pins`]);
    expect(said).toEqual(['Waiting for MacBook: this applies when MacBook is back.']);
    // Not drawn as pinned before MacBook confirms (as a held star); the button stays live for another press.
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.disabled).toBe(false);
    // MacBook back, the held pin delivered: its `artifact-pins` event reads the pins again, and it shows.
    serverPins = [{ key: 'att_far', thread_id: FAR, pinned_at: '2026-11-20T10:05:00.000Z', machine: MAC }];
    await act(async () => readArtifactPins());
    expect(button.getAttribute('aria-pressed')).toBe('true');
  } finally {
    stop();
  }
});
