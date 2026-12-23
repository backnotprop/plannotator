/**
 * The Artifacts wall at Mini (MiniArtifact.tsx) drew an `<img>` with no address for every file that has no picture
 * (a zip, Markdown, subtitles): the browser showed its broken-image icon on each of them. A picture whose address
 * failed did the same. Both now show the file's type icon on the tile's own 4:3 face.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';

const hasDom = typeof document !== 'undefined';
// A page address, as the window has: a picture's relative address parses (about:blank fails it, and Mini falls back).
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { ArtifactsWall } = (hasDom ? await import('./components/ArtifactsWall') : {}) as typeof import('./components/ArtifactsWall');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { resetArtifactPinsForTest } = (hasDom ? await import('./artifactPins') : {}) as typeof import('./artifactPins');

const SIZE_KEY = 'plannotator-inbox-artifact-size';
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedSize: string | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ pins: [] })) as unknown as typeof fetch;
  resetArtifactPinsForTest([]);
  savedSize = localStorage.getItem(SIZE_KEY);
  localStorage.setItem(SIZE_KEY, 'mini');
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetArtifactPinsForTest();
  if (savedSize === null) localStorage.removeItem(SIZE_KEY);
  else localStorage.setItem(SIZE_KEY, savedSize);
});

function file(i: number, name: string, kind: string): InboxAttachmentState {
  return {
    id: `att_01K7AAAAAAAAAAAAAAAAAAAAA${i}`,
    name,
    path: `/work/out/${name}`,
    named_path: null,
    kind,
    media_type: kind === 'image' ? 'image/png' : 'application/octet-stream',
    size: 2048,
    width: kind === 'image' ? 1280 : undefined,
    height: kind === 'image' ? 800 : undefined,
    sent_sha256: 'a'.repeat(64),
    sent_at: '2026-12-16T10:00:00.000Z',
    sent_mtime: '2026-12-16T10:00:00.000Z',
    current: { sha256: 'a'.repeat(64), size: 2048, mtime: '2026-12-16T10:00:00.000Z' },
    message_id: `msg_${i}`,
    changed_since_sent: false,
    unavailable: null,
  } as InboxAttachmentState;
}

function row(attachment: InboxAttachmentState): InboxArtifactRow {
  return {
    key: `file:${attachment.id}`,
    thread_id: 'msg_01M6XV5A40WH334FPF7KQQH5S5',
    thread_title: 'Release notes',
    project: { id: 'prj_1', name: 'harbor' },
    message_id: attachment.message_id,
    at: new Date().toISOString(),
    author: { kind: 'agent', host: 'claude-code', session: 's', name: 'Claude Code' } as InboxArtifactRow['author'],
    type: attachment.kind === 'image' ? 'images' : 'other',
    attachment,
    inline: false,
    guide: null,
    archived: false,
    pinned_at: null,
  } as InboxArtifactRow;
}

async function mountWall(files: InboxAttachmentState[]): Promise<HTMLElement> {
  const page = { artifacts: files.map(row), next_cursor: null, total: files.length, counts: { all: files.length, pinned: 0, types: { images: 1, videos: 0, pages: 0, documents: 0, other: 3 } } };
  const read = (async (query: { view?: string }) => (query.view === 'key' ? { ...page, artifacts: [] } : page)) as unknown as typeof import('./api').inboxApi.artifacts;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <SidebarProvider>
        <ArtifactsWall pinned={false} onPinned={() => {}} onOpen={() => {}} phone={false} read={read} />
      </SidebarProvider>,
    ),
  );
  return host;
}

const tileOf = (el: HTMLElement, name: string) => el.querySelector<HTMLElement>(`.ib-art-mini:has([data-wall-name="${name}"])`)!;

test.skipIf(!hasDom)('Mini tiles of a zip, a Markdown file and subtitles draw no img, only their type face', async () => {
  const el = await mountWall([file(1, 'bundle.zip', 'file'), file(2, 'notes.md', 'markdown'), file(3, 'talk.srt', 'text')]);
  for (const name of ['bundle.zip', 'notes.md', 'talk.srt']) {
    const tile = tileOf(el, name);
    expect(tile).toBeTruthy();
    expect(tile.querySelector('img')).toBeNull();
    expect(tile.querySelector('[data-mini-file] svg')).toBeTruthy();
  }
});

test.skipIf(!hasDom)('a Mini picture whose address fails turns into the file face', async () => {
  const el = await mountWall([file(4, 'gone.png', 'image')]);
  const tile = tileOf(el, 'gone.png');
  // A picture loads once its tile is near or armed.
  act(() => tile.focus());
  const img = tile.querySelector('img');
  expect(img).toBeTruthy();
  act(() => {
    img!.dispatchEvent(new Event('error'));
  });
  expect(tile.querySelector('img')).toBeNull();
  expect(tile.querySelector('[data-mini-file] svg')).toBeTruthy();
});
