/**
 * The coordinator's Context tab (context/CoordinatorContext.tsx), rendered on its own over a fake network. What this
 * catches: a drop that writes the coordinator once per file (a setup note each) or never, a failed upload that stops
 * the rest or vanishes unsaid, a linked computer's coordinator whose files go to this computer, and a row to
 * Instructions and setup that opens another chat's page or leaves focus lost on Back to chat.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCoordinator } from '../../../shared/inbox/coordinator-types';

const hasDom = typeof document !== 'undefined';
const ID = 'coo_01KBZ0000000000000000000AB';
const STUDIO = 'ibx_01KBZ0000000000000000000ST';
const at = new Date().toISOString();

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
let savedXhr: unknown;
let uploads: string[] = [];
let writes: { path: string; body: Record<string, unknown> }[] = [];

/** uploadFile's XMLHttpRequest: answers an upload id named after the file, or refuses `broken.pdf`. */
class FakeXhr {
  status = 0;
  responseText = '';
  upload = { onprogress: null as ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private path = '';
  open(_method: string, path: string) {
    this.path = path;
  }
  setRequestHeader() {}
  abort() {}
  send() {
    const name = new URL(this.path, 'http://x').searchParams.get('name')!;
    uploads.push(this.path);
    setTimeout(() => {
      const ok = name !== 'broken.pdf';
      this.status = ok ? 200 : 507;
      this.responseText = JSON.stringify(ok ? { upload: { upload_id: `upl_${name}`, name } } : { error: 'The disk is full.', code: 'upload_no_space' });
      this.onload?.();
    }, 5);
  }
}

beforeEach(() => {
  if (!hasDom) return;
  uploads = [];
  writes = [];
  savedXhr = (globalThis as Record<string, unknown>).XMLHttpRequest;
  (globalThis as Record<string, unknown>).XMLHttpRequest = FakeXhr;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  (globalThis as Record<string, unknown>).XMLHttpRequest = savedXhr;
  (await import('../coordinatorStore')).resetCoordinatorsForTest();
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  throw new Error(`never: ${what}`);
}

async function open(coordinator: InboxCoordinator) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if ((init?.method ?? 'GET') === 'GET') return Response.json({ serverSession: 's', computers: [] });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    writes.push({ path, body });
    const added = ((body.add as string[] | undefined) ?? []).map((upload) => ({ id: `att_${upload.slice(4)}`, name: upload.slice(4), path: `/data/${upload}`, size: 1, at }));
    return Response.json({ serverSession: 's', ok: true, coordinator: { ...coordinator, machine: undefined, files: [...(coordinator.files ?? []), ...added] } });
  }) as typeof fetch;
  const store = await import('../coordinatorStore');
  store.setCoordinatorsForTest(true, [coordinator]);
  const { CoordinatorContext } = await import('./CoordinatorContext');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = (c: InboxCoordinator) => act(() => root!.render(<CoordinatorContext coordinator={c} thread={{} as never} visible phone={false} />));
  draw(coordinator);
  return { draw };
}

function drop(files: File[]) {
  const panel = host!.querySelector('[data-co-context]')!;
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files, dropEffect: '' } });
  act(() => void panel.dispatchEvent(event));
}

const record = (machine?: string): InboxCoordinator => ({ id: ID, thread_id: 'msg_chat', name: 'Release desk', created_at: at, managed: [], ...(machine ? { machine } : {}) });

test.skipIf(!hasDom)('a drop is one write with every upload that came through; a failed one stays, says why, and can be dismissed', async () => {
  const { draw } = await open(record());
  drop([new File(['a'], 'brief.md'), new File(['b'], 'broken.pdf'), new File(['c'], 'roadmap.png')]);
  await until(() => writes.length === 1, 'the one write');
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  expect(uploads).toHaveLength(3);
  expect(writes).toHaveLength(1);
  expect(writes[0]!.path).toBe(`/api/inbox/coordinators/${ID}/files`);
  expect(writes[0]!.body.add).toEqual(['upl_brief.md', 'upl_roadmap.png']);
  draw({ ...record(), files: [{ id: 'att_brief.md', name: 'brief.md', path: '/data/upl_brief.md', size: 1, at }, { id: 'att_roadmap.png', name: 'roadmap.png', path: '/data/upl_roadmap.png', size: 1, at }] });
  expect([...host!.querySelectorAll('[data-cx-file]')].map((row) => row.getAttribute('data-cx-file'))).toEqual(['att_brief.md', 'att_roadmap.png']);
  const failed = host!.querySelectorAll('[data-cx-sending]');
  expect([...failed].map((row) => row.textContent)).toEqual([expect.stringContaining('broken.pdf')]);
  expect(failed[0]!.querySelector('[role="alert"]')?.textContent?.length).toBeGreaterThan(0);
  act(() => (failed[0]!.querySelector('button[aria-label="Dismiss broken.pdf"]') as HTMLButtonElement).click());
  expect(host!.querySelectorAll('[data-cx-sending]')).toHaveLength(0);
});

test.skipIf(!hasDom)("a linked computer's coordinator: the file uploads there and the write goes there", async () => {
  await open(record(STUDIO));
  drop([new File(['a'], 'brief.md')]);
  await until(() => writes.length === 1, 'the write');
  expect(uploads[0]).toStartWith(`/api/inbox/m/${STUDIO}/uploads?`);
  expect(writes[0]!.path).toBe(`/api/inbox/m/${STUDIO}/coordinators/${ID}/files`);
});

test.skipIf(!hasDom)("the row opens this chat's Instructions and setup, and Back to chat finds the row again", async () => {
  const pages = await import('../coordinatorPageOpen');
  await open({ ...record(), instructions: { text: 'Merge small fixes without asking.\nUse German in chat.', at } });
  const row = host!.querySelector<HTMLButtonElement>('[data-cx-setup="msg_chat"]')!;
  expect(row.textContent).toContain('Merge small fixes without asking.');
  expect(row.textContent).not.toContain('German');
  let shown = false;
  function Probe() {
    shown = pages.useCoordinatorPageOpen('msg_chat');
    return null;
  }
  const probe = createRoot(document.createElement('div'));
  act(() => probe.render(<Probe />));
  act(() => row.click());
  expect(shown).toBe(true);
  act(() => pages.closeCoordinatorPage('msg_chat'));
  pages.focusChatMore('msg_chat');
  await until(() => document.activeElement === row, 'focus on the row');
  act(() => probe.unmount());
});
