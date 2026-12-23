/**
 * Move to trash on the Artifacts page (ArtifactsWall.tsx, data/artifactMarks.ts `withoutPressedTrash`). DOM-gated (DOM_TESTS=1).
 * What would regress: the tile staying until the rows are read again (it waited ~120 ms, then the read), a read that was
 * already on its way when Trash was pressed drawing the tile again, and a refused Trash (here or on the linked machine
 * the thread lives on) leaving the tile gone or unsaid.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxArtifactRow, InboxArtifactsPage } from '@plannotator/core/inbox-artifact-pins';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { ArtifactsWall } = (hasDom ? await import('./components/ArtifactsWall') : {}) as typeof import('./components/ArtifactsWall');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { resetArtifactPinsForTest } = (hasDom ? await import('./artifactPins') : {}) as typeof import('./artifactPins');
const { noteThreadMarks, sayArtifactMarks } = (hasDom ? await import('./data/artifactMarks') : {}) as typeof import('./data/artifactMarks');
const { errorToast } = (hasDom ? await import('./toastError') : {}) as typeof import('./toastError');
const { rememberMachine, resetMachineRoutes, setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');

const THREAD = 'msg_01M6XV5A40WH334FPF7KQQH5S5';
const FAR = 'msg_01M6XV5A40WH334FPF7KQQFAR0';
const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MAC = `ibx_01K${'0'.repeat(22)}M`;
const COUNTS: InboxArtifactsPage['counts'] = { all: 2, pinned: 0, types: { images: 0, videos: 0, pages: 0, documents: 0, other: 2 } };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** Each Trash write, held until `answerTrash`: its address and the status it gets. */
let trashWrites: { url: string; answer: (status: number) => void }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  trashWrites = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/artifact-marks')) {
      const status = await new Promise<number>((answer) => trashWrites.push({ url, answer }));
      const body = status < 400 ? { ok: true } : { error: 'No artifact att_far in thread msg_far.', code: 'artifact_not_found' };
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }
    return Response.json({ pins: [] });
  }) as typeof fetch;
  resetArtifactPinsForTest([]);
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

function file(name: string, thread = THREAD): InboxArtifactRow {
  return {
    key: `att_${name}`,
    thread_id: thread,
    thread_title: 'Checkout',
    project: { id: 'prj_1', name: 'harbor' },
    message_id: 'msg_1',
    at: new Date().toISOString(),
    author: { kind: 'agent', host: 'claude-code', session: 's', name: 'Claude Code' } as InboxArtifactRow['author'],
    type: 'other',
    attachment: { id: `att_${name}`, name: `${name}.zip`, kind: 'file' } as InboxArtifactRow['attachment'],
    inline: false,
    guide: null,
    archived: false,
    pinned_at: null,
    mark: {},
    ...(thread === FAR ? { machine: MAC } : {}),
  };
}

/** The Wall's page reads, each held until answered; the Key band's read answers at once, empty. */
function heldReads() {
  const waiting: ((page: InboxArtifactsPage) => void)[] = [];
  const read = ((query: { view?: string }) => {
    if (query.view === 'key') return Promise.resolve({ artifacts: [], next_cursor: null, total: 0, counts: COUNTS });
    return new Promise<InboxArtifactsPage>((answer) => waiting.push(answer));
  }) as unknown as typeof import('./api').inboxApi.artifacts;
  const answer = (rows: InboxArtifactRow[]) => act(async () => waiting.shift()!({ artifacts: rows, next_cursor: null, total: rows.length, counts: COUNTS }));
  return { read, answer, pending: () => waiting.length };
}

function mount(read: typeof import('./api').inboxApi.artifacts): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<SidebarProvider><ArtifactsWall pinned={false} onPinned={() => {}} onOpen={() => {}} phone={false} read={read} /></SidebarProvider>));
  return host;
}

const wait = (ms: number) => act(async () => new Promise<void>((done) => setTimeout(done, ms)));
const tiles = (el: HTMLElement) => [...el.querySelectorAll('[data-wall-artifact]')].map((t) => t.getAttribute('data-wall-artifact'));
const answerTrash = (status: number) => act(async () => trashWrites.shift()!.answer(status));

test.skipIf(!hasDom)('Trash: the tile leaves at once, and a read already on its way does not bring it back', async () => {
  const reads = heldReads();
  const el = mount(reads.read);
  await reads.answer([file('a'), file('b')]);
  expect(tiles(el)).toEqual(['att_a', 'att_b']);
  // A change of marks elsewhere reads the rows again: that read is on its way when Trash is pressed.
  act(() => noteThreadMarks(THREAD, { artifact_marks: [] }));
  await wait(160);
  expect(reads.pending()).toBe(1);
  act(() => el.querySelector<HTMLButtonElement>('[data-artifact-trash="att_a"]')!.click());
  expect(tiles(el)).toEqual(['att_b']);
  await answerTrash(200);
  // The read began before the server took the Trash, so it still lists the file: the tile stays gone.
  await reads.answer([file('a'), file('b')]);
  expect(tiles(el)).toEqual(['att_b']);
  // The next read, begun after, is the server's word.
  await wait(160);
  expect(reads.pending()).toBe(1);
  await reads.answer([file('b')]);
  expect(tiles(el)).toEqual(['att_b']);
});

test.skipIf(!hasDom)('a Trash the linked machine refuses brings the tile back, and the toast says why', async () => {
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio', marks: [] },
    { id: MAC, name: 'MacBook', marks: ['artifact-marks'], list_cursor: 3, state: 'online' },
  ]);
  rememberMachine([FAR, 'att_far'], MAC);
  const shown: { icon?: string; lead: string }[] = [];
  const stop = sayArtifactMarks(() => {}, (cause, words) => shown.push(errorToast(cause, words?.fallback ?? 'The thread did not change.', { gone: words?.gone, plain: true })));
  try {
    const reads = heldReads();
    const el = mount(reads.read);
    await reads.answer([file('far', FAR), file('b')]);
    act(() => el.querySelector<HTMLButtonElement>('[data-artifact-trash="att_far"]')!.click());
    expect(tiles(el)).toEqual(['att_b']);
    expect(trashWrites.map((w) => w.url)).toEqual([`/api/inbox/m/${MAC}/artifact-marks`]);
    await answerTrash(422);
    expect(tiles(el)).toEqual(['att_far', 'att_b']);
    expect(shown.map(({ icon, lead }) => ({ icon, lead }))).toEqual([{ icon: 'warn', lead: 'This file is no longer in its thread.' }]);
  } finally {
    stop();
  }
});
