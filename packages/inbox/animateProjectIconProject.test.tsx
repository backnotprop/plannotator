/**
 * Set icon… → "Animate it" on a project opens New message about THAT project, whatever thread is open: its To lists
 * that project's agents first, and with no agent its line names that project. What regresses: with a thread of
 * harbor open, animating fern-api's icon opened a message that said "No agent is running in harbor." and listed
 * harbor's agents first, because compose took its project from the open thread.
 *
 * The real chain without an Inbox: the project row's Set icon… and "Animate it" (ProjectRow.tsx, ProjectIconDialog.tsx,
 * AnimateIt.tsx) over the Inbox's real icon sets and "Animate it" routes on a temp folder behind a fetch stand-in; the
 * New message it asks for (compose/openComposer.ts `composeRequestOf`, as App.tsx turns it into a request) in the real
 * ComposeDialog, given harbor as the project the person is looking at (App.tsx's `composeCurrent` for an open harbor
 * thread), over its `transport` seam.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProjectFolder } from './api';
import type { ComposerPrefill } from './compose/openComposer';
import { createInboxAgentFacesFile } from '../shared/inbox/agent-faces';
import { createAgentIcons } from '../server/inbox-agent-icons';
import { createBuiltInIconSets, createInboxIconSets } from '../server/inbox-icon-sets';
import { createIconSetFetcher } from '../server/inbox-icon-set-fetch';
import { createInboxIconAnimate } from '../server/inbox-icon-animate';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}
const { ProjectRow } = (hasDom ? await import('./components/ProjectRow') : {}) as typeof import('./components/ProjectRow');
const { RowMarksScope } = (hasDom ? await import('./letterMarks') : {}) as typeof import('./letterMarks');
const { learnProjects, resetKnownProjectsForTests } = (hasDom ? await import('./projectPictures') : {}) as typeof import('./projectPictures');
const sets = (hasDom ? await import('./agents/iconSets') : {}) as typeof import('./agents/iconSets');
const composer = (hasDom ? await import('./compose/openComposer') : {}) as typeof import('./compose/openComposer');
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { lookFromRows } = await import('./listLook');

const FERN_ID = 'prj_01JZ0000000000000000000002';
const FERN = { id: FERN_ID, name: 'fern-api', key: 'fern-api', root: '/code/fern-api', created_at: '2026-11-01T00:00:00.000Z', threads: 2, unread: 0, listed: 2, archived: 0 } as ProjectFolder;
/** The open thread's project: what App.tsx hands compose as `current` while a harbor thread is open. */
const HARBOR = { id: 'prj_01JZ0000000000000000000001', root: '/code/harbor', name: 'harbor' };
const MARKS_ON = lookFromRows(['marksProjects']);

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let opened: ComposerPrefill[] = [];
const onOpen = (event: Event) => opened.push((event as CustomEvent<ComposerPrefill>).detail);
const looks = new Map<string, { hue: number; face?: string; glyph?: string }>();

/** The Inbox's icon sets and "Animate it" routes on a temp folder, behind a fetch stand-in. */
function inbox() {
  const dir = join(mkdtempSync(join(tmpdir(), 'pn-animate-project-dom-')), 'inbox');
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
  const builtIn = createBuiltInIconSets();
  const fetcher = createIconSetFetcher({ dir: join(dir, 'icon-sets'), pointer: null, builtIn: builtIn.ids });
  const setsRoute = createInboxIconSets({ builtIn, fetcher, serverSession: 'srv', readBody, json }).route;
  const animate = createInboxIconAnimate({
    inboxDir: dir,
    icons: createAgentIcons({ dir: join(dir, 'agent-icons') }),
    faces: createInboxAgentFacesFile(dir, () => {}),
    serverSession: 'srv',
    readBody,
    json,
    touch: () => {},
    setIconKept: async (set, icon) => !!(await builtIn.read(set, icon)),
    projects: { has: (id) => id === FERN_ID, look: (id) => looks.get(id), setLook: (id, look) => (looks.set(id, look), true), changed: () => {} },
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const req = new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) });
    try {
      return (await setsRoute(req, url)) ?? (await animate.route(req, url)) ?? new Response('{}', { status: 404 });
    } catch (cause) {
      const error = cause as { message: string; code: string };
      return json({ error: error.message, code: error.code }, 422);
    }
  }) as typeof fetch;
}

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  opened = [];
  looks.clear();
  window.localStorage.clear();
  window.addEventListener(composer.OPEN_COMPOSER_EVENT, onOpen);
  resetKnownProjectsForTests();
  sets.resetIconSets();
  learnProjects([FERN]);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  window.removeEventListener(composer.OPEN_COMPOSER_EVENT, onOpen);
  resetKnownProjectsForTests();
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 8; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}
async function press(target: HTMLElement | null) {
  if (!target) throw new Error('nothing to press');
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
  await settle();
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);

/** fern-api's row: ⋯ → Set icon… → Sets → a set's icon → "Animate it". Returns the New message it asked for. */
async function animateFernIcon(): Promise<ComposerPrefill> {
  inbox();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <RowMarksScope look={MARKS_ON}>
        <ProjectRow project={FERN} count={0} on={false} held={false} readable phone={false} onOpen={() => {}} onAction={() => {}} onPicture={async () => true} />
      </RowMarksScope>,
    );
  });
  // Each control once it is drawn: the sets and a set's icons come from fetches (the routes above read files), which
  // a loaded runner finished after `settle`'s few turns (CI: "nothing to press" on the dcss set).
  for (const selector of [`[data-pmore="${FERN_ID}"]`, '[data-project-action="picture"]', '[data-pgi-place="sets"]', '[data-set="dcss"]', '[data-set-icon="orc"]', '[data-animate-go]']) {
    await until(() => $(selector) !== null, selector);
    await press($(selector));
  }
  await until(() => opened.length === 1, 'New message');
  act(() => root?.unmount());
  host.remove();
  return opened[0]!;
}

const session = (id: string, rootDir: string) => ({ session: id, host: 'claude-code', started_at: '2026-12-01T10:00:00.000Z', last_seen_at: '2026-12-01T10:00:00.000Z', busy: false, idle_since: null, last_thread: null, root: rootDir });

/** New message as App.tsx opens it from `prefill`, while a harbor thread is open. */
async function compose(prefill: ComposerPrefill, projects: unknown[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ComposeDialog
        request={composer.composeRequestOf(prefill, null)}
        phone={false}
        current={HARBOR}
        lastSent={null}
        home="/Users/me"
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => {}}
        transport={{ sessions: async () => ({ serverSession: 's', home: '/Users/me', projects }) as never, startThread: async () => ({ thread_id: 't1' }), drafts: false, uploads: false }}
      />,
    );
  });
}
const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;

test.skipIf(!hasDom)('with a harbor thread open, animating fern-api’s icon opens a message whose no-agent line names fern-api', async () => {
  const prefill = await animateFernIcon();
  await compose(prefill, []);
  await until(() => inDialog('[data-compose-note="none"]') !== null, 'the no-agent note');
  expect(inDialog('[data-compose-note="none"] b')!.textContent).toBe('No agent is running in fern-api.');
});

test.skipIf(!hasDom)('with a harbor thread open, animating fern-api’s icon opens To on fern-api’s agents first', async () => {
  const prefill = await animateFernIcon();
  await compose(prefill, [
    { project: { id: HARBOR.id, name: HARBOR.name, root: HARBOR.root }, sessions: [session('s_harbor', HARBOR.root)] },
    { project: { id: FERN_ID, name: FERN.name, root: FERN.root }, sessions: [session('s_fern', FERN.root)] },
  ]);
  await until(() => inDialog('[data-compose-picker] [data-compose-project]') !== null, 'To’s list');
  const rows = [...document.querySelectorAll<HTMLElement>('dialog[data-compose] [data-compose-picker] [data-compose-project]')];
  expect(rows.map((row) => row.dataset.composeProject)).toEqual(['fern-api', 'harbor']);
});
