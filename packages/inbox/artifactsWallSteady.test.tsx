/**
 * The Artifacts page's bar holds still while its reads come (ArtifactsWall.tsx `WallCount`, inbox.css `.ib-wall-n`).
 * On a slow link the All and Pinned buttons grew when their counts arrived (64 to 81 px) and pushed the type chips
 * after them about 42 px to the right: on the first load, after every filter change (the counts went while the next
 * read came) and on every way back from a tile.
 *
 * Failures to catch: a count drawn only once it is known (no slot before it), the counts dropped while a filter's read
 * comes, the counts a tile was opened with not shown at once on the way back, and Show more changing its width as it
 * turns to Loading…. Only a browser measures the width; this guards that the slot and the counts are there from the
 * first frame; and the page reading All twice on every open (the pins' first read taken for a change). DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { expectFocusOn } from '../../tests/helpers/focus';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxArtifactRow, InboxArtifactsPage } from '@plannotator/core/inbox-artifact-pins';

const hasDom = typeof document !== 'undefined';
// A page address, as the window has: a picture's relative address parses (about:blank fails it, and Mini falls back).
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { ArtifactsWall } = (hasDom ? await import('./components/ArtifactsWall') : {}) as typeof import('./components/ArtifactsWall');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { resetArtifactPinsForTest } = (hasDom ? await import('./artifactPins') : {}) as typeof import('./artifactPins');
const { wallPlace } = (hasDom ? await import('./app/wallReturn') : {}) as typeof import('./app/wallReturn');

const THREAD = 'msg_01M6XV5A40WH334FPF7KQQH5S5';
const COUNTS: InboxArtifactsPage['counts'] = { all: 128, pinned: 4, types: { images: 100, videos: 0, pages: 0, documents: 28, other: 0 } };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ pins: [] })) as unknown as typeof fetch;
  resetArtifactPinsForTest([]);
  window.history.replaceState(null, '', window.location.href);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetArtifactPinsForTest();
  window.history.replaceState(null, '', window.location.href);
});

function row(i: number): InboxArtifactRow {
  return {
    key: `guide:msg_${i}`,
    thread_id: THREAD,
    thread_title: 'Checkout',
    project: { id: 'prj_1', name: 'harbor' },
    message_id: `msg_${i}`,
    at: new Date().toISOString(),
    author: { kind: 'agent', host: 'claude-code', session: 's', name: 'Claude Code' } as InboxArtifactRow['author'],
    type: 'documents',
    attachment: null,
    inline: false,
    guide: { sha256: String(i).repeat(64).slice(0, 64), input_sha256: 'a'.repeat(64), bytes: 10, title: `Guide ${i}`, sections: 1, files: 1, additions: 1, deletions: 0 },
    archived: false,
    pinned_at: null,
  } as InboxArtifactRow;
}

/** The wall's reads, each held until answered: a slow link. */
function heldReads() {
  const waiting: ((page: InboxArtifactsPage) => void)[] = [];
  const queries: Record<string, unknown>[] = [];
  const read = ((query: Record<string, unknown>) => {
    // The Key artifacts band's own read answers at once, empty: the held ones are the days'.
    if (query.view === 'key') return Promise.resolve({ artifacts: [], next_cursor: null, total: 0, counts: COUNTS });
    queries.push(query);
    return new Promise<InboxArtifactsPage>((answer) => waiting.push(answer));
  }) as unknown as typeof import('./api').inboxApi.artifacts;
  const answer = async (page: Partial<InboxArtifactsPage> = {}) => {
    const next = waiting.shift()!;
    await act(async () => next({ artifacts: [row(1), row(2)], next_cursor: '2', total: 128, counts: COUNTS, ...page } as InboxArtifactsPage));
  };
  return { read, answer, queries, pending: () => waiting.length };
}

function mount(read: typeof import('./api').inboxApi.artifacts, onOpen: (row: InboxArtifactRow) => void = () => {}, phone = false): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <ArtifactsWall pinned={false} onPinned={() => {}} onOpen={onOpen} phone={phone} read={read} />
      </SidebarProvider>,
    ),
  );
  return host;
}

/** The count each Show button draws: its slot's text, or null with no slot. */
const shown = (el: HTMLElement) => (['all', 'pinned'] as const).map((k) => el.querySelector(`[data-wall-show="${k}"] .ib-wall-n`)?.textContent ?? null);

test.skipIf(!hasDom)('the Show counts have their slot before the first read answers, and keep their counts while a filter reads again', async () => {
  const reads = heldReads();
  const el = mount(reads.read);
  // No answer yet: each button already has its count's slot, empty.
  expect(shown(el)).toEqual(['', '']);
  await reads.answer();
  expect(shown(el)).toEqual(['128', '4']);
  // A type chip reads again: the counts shown stay until the next ones come.
  act(() => el.querySelector<HTMLButtonElement>('[data-wall-type="images"]')!.click());
  expect(reads.pending()).toBe(1);
  expect(shown(el)).toEqual(['128', '4']);
  await reads.answer({ counts: { ...COUNTS, all: 100 } });
  expect(shown(el)).toEqual(['100', '4']);
});

test.skipIf(!hasDom)('back from a tile, the counts it was opened with show from the first frame', async () => {
  const first = heldReads();
  const opened: InboxArtifactRow[] = [];
  const el = mount(first.read, (r) => opened.push(r));
  await first.answer();
  act(() => el.querySelector<HTMLButtonElement>('[data-wall-artifact="guide:msg_2"] .ib-wall-tile')!.click());
  expect(opened.map((r) => r.key)).toEqual(['guide:msg_2']);
  expect(wallPlace()?.counts).toEqual(COUNTS);
  act(() => root!.unmount());
  host!.remove();

  // The wall again (Back), its read not answered yet.
  const again = heldReads();
  const back = mount(again.read);
  expect(again.pending()).toBe(1);
  expect(shown(back)).toEqual(['128', '4']);
});

test.skipIf(!hasDom)('Show more holds both its words in one place: pressed, it says Loading… at the same width', async () => {
  const reads = heldReads();
  const el = mount(reads.read);
  await reads.answer();
  const button = () => el.querySelector<HTMLButtonElement>('.ib-wall-more button')!;
  const words = () => [...button().children].map((s) => `${s.textContent}${s.hasAttribute('data-off') ? ' (hidden)' : ''}`);
  expect(words()).toEqual(['Show more', 'Loading… (hidden)']);
  act(() => button().click());
  expect(reads.queries.at(-1)).toMatchObject({ cursor: '2' });
  expect(words()).toEqual(['Show more (hidden)', 'Loading…']);
});

test.skipIf(!hasDom)('Back from beyond the first 200 artifacts follows the cursor until the opened file is available', async () => {
  const { keepWallPlace } = await import('./app/wallReturn');
  keepWallPlace({ key: 'guide:msg_220', top: 7000, shown: 240, type: null, archived: false });
  const reads = heldReads();
  const el = mount(reads.read);
  const wall = el.querySelector<HTMLElement>('[data-artifacts-wall]')!;
  Object.defineProperty(wall, 'clientHeight', { value: 500 });
  const style = document.createElement('style');
  style.textContent = '.ib-wall-grid { grid-template-columns: 180px 180px 180px 180px 180px; row-gap: 10px }';
  wall.appendChild(style);
  const rect = Element.prototype.getBoundingClientRect;
  try {
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches('li[aria-hidden]')) return new DOMRect(0, 0, 180, 150);
      if (this.matches('.ib-wall-grid')) return new DOMRect(0, -wall.scrollTop, 940, 0);
      return rect.call(this);
    };
    await reads.answer({ artifacts: Array.from({ length: 200 }, (_, i) => row(i)), next_cursor: 'follow-this', total: 240 });
    expect(reads.queries.at(-1)).toMatchObject({ cursor: 'follow-this' });
    await reads.answer({ artifacts: Array.from({ length: 40 }, (_, i) => row(i + 200)), next_cursor: null, total: 240 });
    expectFocusOn(wall.querySelector('[data-wall-artifact="guide:msg_220"] .ib-wall-tile'), 'the opened guide on the second page');
    expect(wall.scrollTop).toBe(7000);
    expect(wall.querySelectorAll('[data-wall-artifact]').length).toBeLessThan(40);
  } finally {
    Element.prototype.getBoundingClientRect = rect;
  }
});

test.skipIf(!hasDom)('the phone can change a previous Larger choice without losing the filter or rereading the wall', async () => {
  const legacy = 'plannotator-inbox-artifacts-wall-size';
  const current = 'plannotator-inbox-artifact-size';
  const saved = [legacy, current].map(key => [key, localStorage.getItem(key)] as const);
  try {
    localStorage.setItem(legacy, 'large');
    localStorage.removeItem(current);
    const reads = heldReads();
    const el = mount(reads.read, undefined, true);
    await reads.answer();
    const selected = () => el.querySelector('[data-artifact-size][aria-pressed=true]')?.getAttribute('aria-label');
    expect(selected()).toBe('Large');
    const images = el.querySelector<HTMLButtonElement>('[data-wall-type="images"]')!;
    act(() => images.click());
    await reads.answer();
    act(() => el.querySelector<HTMLButtonElement>('[data-artifact-size="standard"]')!.click());
    expect(selected()).toBe('Standard');
    expect(images.getAttribute('aria-pressed')).toBe('true');
    expect(reads.pending()).toBe(0);
    expect(localStorage.getItem(current)).toBe('standard');
  } finally {
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  }
});

test.skipIf(!hasDom)('resizing across days keeps the current file, including at the next day heading', async () => {
  const key = 'plannotator-inbox-artifact-size';
  const saved = localStorage.getItem(key);
  const rect = Element.prototype.getBoundingClientRect;
  try {
    localStorage.setItem(key, 'standard');
    const reads = heldReads();
    const wall = mount(reads.read).querySelector<HTMLElement>('[data-artifacts-wall]')!;
    Object.defineProperty(wall, 'clientHeight', { value: 400 });
    const style = document.createElement('style');
    style.textContent = '.ib-wall-grid { grid-template-columns: 250px; row-gap: 0px }';
    wall.appendChild(style);
    Element.prototype.getBoundingClientRect = function () {
      const height = wall.dataset.size === 'large' ? 200 : 100;
      if (this.matches('li[aria-hidden]')) return new DOMRect(0, 0, 250, height);
      if (this.matches('.ib-wall-day')) return new DOMRect(0, -wall.scrollTop, 250, height * 8);
      if (this.matches('.ib-wall-grid')) {
        const second = this.parentElement!.previousElementSibling?.matches('.ib-wall-day');
        return new DOMRect(0, (second ? height * 8 + 50 : 0) - wall.scrollTop, 250, 0);
      }
      return rect.call(this);
    };
    const artifacts = Array.from({ length: 16 }, (_, i) => ({ ...row(i), at: i < 8 ? '2026-10-02T12:00:00Z' : '2026-10-01T12:00:00Z' }));
    await reads.answer({ artifacts, next_cursor: null, total: 16 });
    const resize = (top: number, size: string) => {
      act(() => {
        wall.scrollTop = top;
        wall.dispatchEvent(new Event('scroll'));
      });
      act(() => wall.querySelector<HTMLButtonElement>(`[data-artifact-size="${size}"]`)!.click());
    };
    // The sixth file stays at the top even though its new position was in day two.
    resize(500, 'large');
    expect(wall.scrollTop).toBe(1000);
    expect(wall.querySelector('[data-wall-artifact="guide:msg_5"]')).toBeTruthy();
    // Day two's first file stays 30px below the top when day one shrinks.
    resize(1620, 'standard');
    expect(wall.scrollTop).toBe(820);
    expect(wall.querySelector('[data-wall-artifact="guide:msg_8"]')).toBeTruthy();
  } finally {
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    Element.prototype.getBoundingClientRect = rect;
  }
});

test.skipIf(!hasDom)('Mini on the phone Wall opens the right file and offers its pin on focus without a player', async () => {
  const key = 'plannotator-inbox-artifact-size';
  const saved = localStorage.getItem(key);
  try {
    localStorage.setItem(key, 'mini');
    const reads = heldReads();
    const opened: string[] = [];
    const el = mount(reads.read, target => opened.push(target.key), true);
    const film = {
      ...row(0), key: 'att_01K7GGGGGGGGGGGGGGGGGGGGGG', type: 'videos', guide: null,
      attachment: { id: 'att_01K7GGGGGGGGGGGGGGGGGGGGGG', name: 'tour.webm', kind: 'video', duration_ms: 18000 },
    } as InboxArtifactRow;
    await reads.answer({ artifacts: [film, row(1)], next_cursor: null, total: 2 });
    const tile = el.querySelector<HTMLButtonElement>('.ib-wall-tile[data-badge]')!;
    expect(tile.dataset.badge).toContain('0:18');
    expect(tile.querySelector('img')?.getAttribute('src')).toContain('poster=1');
    expect(el.querySelector('video, [data-artifact-pin]')).toBeNull();
    act(() => tile.focus());
    expect(el.querySelector('[data-artifact-pin]')?.getAttribute('data-artifact-pin')).toBe(film.key);
    act(() => tile.click());
    expect(opened).toEqual([film.key]);
    expect(wallPlace()?.key).toBe(film.key);
  } finally {
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
  }
});

test.skipIf(!hasDom)('opening reads All once: the pins arriving is no change; a real pin change still reads again', async () => {
  const { setArtifactPinned } = await import('./artifactPins');
  resetArtifactPinsForTest();
  let all = 0;
  const read = ((query: Record<string, unknown>) => {
    if (query.view !== 'key') all += 1;
    return Promise.resolve({ artifacts: [row(1)], next_cursor: null, total: 1, counts: COUNTS });
  }) as unknown as typeof import('./api').inboxApi.artifacts;
  mount(read);
  await act(async () => new Promise((done) => setTimeout(done, 400)));
  expect(all).toBe(1);
  globalThis.fetch = (async () => Response.json({ pins: [{ key: 'guide:msg_1', thread_id: THREAD, pinned_at: new Date().toISOString() }] })) as unknown as typeof fetch;
  await act(async () => void (await setArtifactPinned(THREAD, 'guide:msg_1', true)));
  await act(async () => new Promise((done) => setTimeout(done, 400)));
  expect(all).toBe(2);
});
