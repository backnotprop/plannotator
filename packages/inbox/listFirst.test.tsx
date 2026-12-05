/**
 * The list first (firstListGate.tsx). On a slow link every request at load shares the one link, so the window's
 * warm-ups (the review reader, search and post chunks, Decision mode's read of every open decision, Tidy's plan) wait
 * until the first list read has landed. What regresses if this fails: they start beside the list read again and the
 * first row comes seconds later on a slow connection; or, the other way, they wait forever when that read fails; or a
 * guided review opened straight from a link waits for a list it does not need.
 *
 * The whole window (InboxApp) over a stubbed fetch and EventSource; no Inbox. DOM-gated: runs under DOM_TESTS=1
 * (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const parts = (hasDom ? await import('./lazyParts') : {}) as typeof import('./lazyParts');
const { readSettingsAtLoad } = (hasDom ? await import('./settingsAtLoad') : {}) as typeof import('./settingsAtLoad');
const { WindowWarmups } =(hasDom ? await import('./firstListGate') : {}) as typeof import('./firstListGate');
const { ThemeProvider } = (hasDom ? await import('@plannotator/ui/components/ThemeProvider') : {}) as typeof import('@plannotator/ui/components/ThemeProvider');

const SESSION = 'srv_list_first';

const settings = {
  serverSession: SESSION,
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  notifications: { enabled: true, dismissed: true, allowed_origin: null },
  decision_mode: { on: true, env: null },
  experimental: { decision_mode: { on: true, env: null } },
};

const list = {
  serverSession: SESSION,
  version: '0.29.0',
  cursor: 0,
  update: null,
  notice: null,
  projects: [{ id: 'prj_harbor', key: 'harbor', name: 'harbor', root: '/src/harbor', created_at: '2026-11-01T09:00:00Z', threads: 0, unread: 0 }],
  project: null,
  sections: [],
};

/** Every request the window made, in order (path without its query). */
let asked: string[] = [];
/** How the list read answers: held until `release`, or failing. */
let listMode: 'held' | 'fails' = 'held';
let release: () => void = () => {};
/** Each warmed part's preload, counted (the window's parts, stubbed so no chunk loads). */
let preloads: string[] = [];
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedPreloads: (() => Promise<unknown>)[] = [];
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

const WARMED = hasDom ? ([['reader', parts.GuideReaderPart], ['search', parts.SearchPalettePart], ['post', parts.PlatformPostPart]] as const) : [];

beforeAll(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0]!;
    asked.push(path);
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/inbox/settings') return answer(settings);
    if (path === '/api/inbox/threads') {
      if (listMode === 'fails') return answer({ error: { code: 'unavailable', message: 'The Inbox is busy.' } }, 503);
      await new Promise<void>((done) => (release = done));
      return answer(list);
    }
    if (path === '/api/inbox/decisions') return answer({ decisions: [] });
    return answer({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };
  savedPreloads = WARMED.map(([, part]) => part.preload);
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  preloads = [];
  release = () => {};
  window.location.hash = '';
  for (const [name, part] of WARMED) {
    (part as { preload: () => Promise<unknown> }).preload = () => {
      preloads.push(name);
      return Promise.resolve({ default: () => null });
    };
  }
});

afterEach(() => {
  if (!hasDom) return;
  release();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  WARMED.forEach(([, part], i) => ((part as { preload: () => Promise<unknown> }).preload = savedPreloads[i]!));
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  throw new Error(`timed out waiting for ${what} (asked: ${asked.join(', ')}; preloads: ${preloads.join(', ')})`);
}

const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

const warmups = () => asked.filter((path) => path === '/api/inbox/decisions' || path === '/api/inbox/tidy');

test.skipIf(!hasDom)('the warm-ups and the decisions read are not asked for until the first list answer is in', async () => {
  listMode = 'held';
  // As the window's entry does (apps/inbox/index.tsx): the settings go out at once, beside the list read.
  readSettingsAtLoad();
  mount(<InboxApp />);
  await until(() => asked.includes('/api/inbox/threads') && asked.includes('/api/inbox/settings'), 'the list and settings reads');
  // Longer than any warm-up waited at load before (Tidy 250 ms, the highlighter 500 ms, the parts 1 s without idle callbacks).
  await pause(1_600);
  expect(warmups()).toEqual([]);
  expect(preloads).toEqual([]);
  release();
  await until(() => asked.includes('/api/inbox/decisions') && asked.includes('/api/inbox/tidy') && preloads.length === WARMED.length, 'the warm-ups after the list');
  expect(preloads[0]).toBe('reader');
}, 30_000);

test.skipIf(!hasDom)('they still start when the first list read fails', async () => {
  listMode = 'fails';
  readSettingsAtLoad();
  mount(<InboxApp />);
  await until(() => asked.includes('/api/inbox/threads'), 'the list read');
  await until(() => asked.includes('/api/inbox/decisions') && asked.includes('/api/inbox/tidy') && preloads.length === WARMED.length, 'the warm-ups after a failed list read');
}, 30_000);

test.skipIf(!hasDom)('a guided review opened before the list is in asks for its reader at once', async () => {
  // No Inbox inside: the window's first list is never read, so its warm-ups never start; the reader asks for itself.
  mount(
    <ThemeProvider defaultTheme="system">
      <WindowWarmups>
        <parts.ReaderPart diff="">
          <p data-reader="" />
        </parts.ReaderPart>
      </WindowWarmups>
    </ThemeProvider>,
  );
  await until(() => preloads.includes('reader'), 'the reader chunk');
  await pause(1_200);
  expect(preloads.filter((name) => name !== 'reader')).toEqual([]);
}, 30_000);
