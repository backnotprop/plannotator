/**
 * Set icon… → Sets and "Animate it" for a project (components/ProjectIconDialog.tsx, agents/SetsBody.tsx,
 * agents/AnimateIt.tsx, letterMarks.tsx `ProjectMark`, projectFaceArt.ts), through the Inbox's real icon sets and
 * "Animate it" routes on a temp folder behind a fetch stand-in: no Inbox is started.
 *
 * The failures this catches: a set's icon picked for a project that never reaches the Inbox as `{ look: { hue, face } }`;
 * a kept set icon one place draws and another does not, or asked of another machine than the project's; an animated
 * picture moving outside the sidebar; a one-colour set's icon drawn as a black picture rather than in the mark's
 * colour; "Animate it" asking before the pick is kept, naming an agent, or sending other words than the agents' with
 * the noun changed.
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
import type { ProjectIconPick } from './projectPictures';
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
const { ProjectMark, RowMarksScope, hueOf } = (hasDom ? await import('./letterMarks') : {}) as typeof import('./letterMarks');
const { learnProjects, resetKnownProjectsForTests } = (hasDom ? await import('./projectPictures') : {}) as typeof import('./projectPictures');
const sets = (hasDom ? await import('./agents/iconSets') : {}) as typeof import('./agents/iconSets');
const composer = (hasDom ? await import('./compose/openComposer') : {}) as typeof import('./compose/openComposer');
const { lookFromRows } = await import('./listLook');

const ID = 'prj_01JZ0000000000000000000001';
const NAME = 'fern-api';
const PROJECT = { id: ID, name: NAME, key: NAME, root: `/code/${NAME}`, created_at: '2026-11-01T00:00:00.000Z', threads: 2, unread: 0, listed: 2, archived: 0 } as ProjectFolder;
const MARKS_ON = lookFromRows(['marksProjects']);

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let picks: ProjectIconPick[] = [];
let asked: string[] = [];
let opened: { subject?: string; body: string; files?: readonly File[] }[] = [];
const onOpen = (event: Event) => opened.push((event as CustomEvent).detail);
/** The project's icon as the Inbox keeps it (its `look`). */
const looks = new Map<string, { hue: number; face?: string; glyph?: string }>();

/** The Inbox's icon sets and "Animate it" routes on a temp folder, behind a fetch stand-in. */
function inbox() {
  const dir = join(mkdtempSync(join(tmpdir(), 'pn-project-sets-dom-')), 'inbox');
  const store = createAgentIcons({ dir: join(dir, 'agent-icons') });
  const file = createInboxAgentFacesFile(dir, () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
  const builtIn = createBuiltInIconSets();
  const fetcher = createIconSetFetcher({ dir: join(dir, 'icon-sets'), pointer: null, builtIn: builtIn.ids });
  const setsRoute = createInboxIconSets({ builtIn, fetcher, serverSession: 'srv', readBody, json }).route;
  const animate = createInboxIconAnimate({
    inboxDir: dir,
    icons: store,
    faces: file,
    serverSession: 'srv',
    readBody,
    json,
    touch: () => {},
    setIconKept: async (set, icon) => !!(await builtIn.read(set, icon)),
    projects: { has: (id) => id === ID, look: (id) => looks.get(id), setLook: (id, look) => (looks.set(id, look), true), changed: () => {} },
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    const req = new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) });
    try {
      return (await setsRoute(req, url)) ?? (await animate.route(req, url)) ?? new Response(null, { status: 204 });
    } catch (cause) {
      const error = cause as { message: string; code: string };
      return json({ error: error.message, code: error.code }, 422);
    }
  }) as typeof fetch;
  return { animate };
}

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  picks = [];
  asked = [];
  opened = [];
  looks.clear();
  window.localStorage.clear();
  window.addEventListener(composer.OPEN_COMPOSER_EVENT, onOpen);
  resetKnownProjectsForTests();
  sets.resetIconSets();
  learnProjects([PROJECT]);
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

/** The sidebar's row and the project's mark at a row's 16 px. `onPicture` keeps the pick as the Inbox would. */
function mount() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const onPicture = async (pick: ProjectIconPick) => {
    picks.push(pick);
    if (pick && 'look' in pick) {
      if (pick.look) looks.set(ID, pick.look);
      else looks.delete(ID);
      learnProjects([{ ...PROJECT, ...(pick.look ? { look: pick.look } : {}) }]);
    }
    return true;
  };
  act(() => {
    root = createRoot(host!);
    root.render(
      <RowMarksScope look={MARKS_ON}>
        <ProjectRow project={PROJECT} count={0} on={false} held={false} readable phone={false} onOpen={() => {}} onAction={() => {}} onPicture={onPicture} />
        <span data-at="16">
          <ProjectMark projectId={ID} name={NAME} size={16} />
        </span>
      </RowMarksScope>,
    );
  });
}

async function settle() {
  for (let i = 0; i < 8; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}
async function press(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
  await settle();
}
async function click(target: HTMLElement | null) {
  if (!target) throw new Error('nothing to click');
  await act(async () => target.click());
  await settle();
}
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const side = () => $('.ib-lm-side')!;
const row = () => $('[data-at="16"] > .ib-lm')!;

/** Set icon… from the project's ⋯, then its Sets place, then a set's tab. */
async function openSets(set: string) {
  await press($(`[data-pmore="${ID}"]`)!);
  await press($('[data-project-action="picture"]')!);
  expect($('[data-dialog="project-icon"]')).not.toBeNull();
  await click($('[data-pgi-place="sets"]'));
  await click($(`[data-set="${set}"]`));
}

test.skipIf(!hasDom)('a set icon picked in Sets is kept as { look: { hue, face } }, and every mark of the project then draws it from the project’s picture route; only the sidebar asks for it moving', async () => {
  inbox();
  mount();
  await openSets('dcss');
  await click($('[data-set-icon="orc"]'));
  // Picking only changes the preview: nothing is kept yet.
  expect(picks).toEqual([]);
  expect($('[data-project-icon-now] > .ib-lm img')?.getAttribute('src')).toContain('/api/inbox/icon-sets/dcss/orc');
  expect(side().querySelector('img')).toBeNull();
  await click($('[data-use-icon]'));
  expect(picks).toEqual([{ look: { hue: hueOf(ID), face: 'set:dcss/orc' } }]);
  expect($('[data-dialog="project-icon"]')).toBeNull();
  for (const mark of [side(), row()]) {
    const src = mark.querySelector('img')?.getAttribute('src') ?? '';
    expect(src).toContain(`/api/inbox/projects/${ID}/picture?face=1`);
    expect(src).toContain(encodeURIComponent('set:dcss/orc'));
    // A pixel set's icon keeps its hard pixels.
    expect(mark.dataset.face).toBe('pixel');
  }
  expect(side().querySelector('img')!.getAttribute('src')).not.toContain('still=1');
  expect(row().querySelector('img')!.getAttribute('src')).toContain('still=1');
  // Opened again, the dialog is on Sets with that icon chosen.
  await press($(`[data-pmore="${ID}"]`)!);
  await press($('[data-project-action="picture"]')!);
  expect($('[data-pgi-place="sets"]')?.getAttribute('aria-selected')).toBe('true');
  expect($('[data-set-icon="orc"]')?.getAttribute('aria-checked')).toBe('true');
});

test.skipIf(!hasDom)('a one-colour set’s icon is a mask in the mark’s colour, on the colour picked, never a picture', async () => {
  inbox();
  mount();
  const other = (hueOf(ID) + 2) % 8;
  await press($(`[data-pmore="${ID}"]`)!);
  await press($('[data-project-action="picture"]')!);
  await click($(`[data-project-hue="${other}"]`));
  await click($('[data-pgi-place="sets"]'));
  await click($('[data-set="game-icons"]'));
  await click($('[data-set-icon="alien-bug"]'));
  await click($('[data-use-icon]'));
  expect(picks).toEqual([{ look: { hue: other, face: 'set:game-icons/alien-bug' } }]);
  for (const mark of [side(), row()]) {
    expect(mark.dataset.kind).toBe('mask');
    expect(mark.dataset.hue).toBe(String(other));
    expect(mark.querySelector('img')).toBeNull();
    expect(mark.querySelector<HTMLElement>('.ib-lm-mask')?.style.getPropertyValue('--set-src')).toContain(`/api/inbox/projects/${ID}/picture?face=1`);
  }
});

test.skipIf(!hasDom)('"Animate it" on a picked set icon keeps it first, asks about this project, and opens New message with the agents’ words naming the project', async () => {
  const { animate } = inbox();
  mount();
  await openSets('dcss');
  await click($('[data-set-icon="orc"]'));
  const go = $('[data-animate-go]');
  expect(go?.textContent).toBe('Animate it');
  await click(go);
  // Kept before the request, so the hand-back finds the project showing it.
  expect(picks).toEqual([{ look: { hue: hueOf(ID), face: 'set:dcss/orc' } }]);
  expect(asked.indexOf('POST /api/inbox/icon-animate')).toBeGreaterThan(-1);
  expect($('[data-dialog="project-icon"]')).toBeNull();
  expect(opened).toHaveLength(1);
  const sent = opened[0]!;
  expect(sent.subject).toBe('Animate a project icon');
  expect(sent.body).toContain(`It is the icon of my project "${NAME}" in my Plannotator Inbox.`);
  expect(sent.body).not.toContain('one of my agents');
  expect(sent.files?.[0]?.name).toBe('project-icon.png');
  const request = /--request (ia_[0-9a-f]{24})/.exec(sent.body)?.[1];
  expect(request).toBeDefined();
  // The agent's hand-back becomes the project's icon; the dialog then offers the way back to the set's icon.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#16a34a"/></svg>';
  const url = new URL('http://localhost/api/inbox/icon-animate');
  const back = await animate.route(new Request(url, { method: 'POST', body: JSON.stringify({ request, picture: `data:image/svg+xml;base64,${btoa(svg)}` }) }), url);
  expect(((await back!.json()) as { applied: boolean }).applied).toBe(true);
  const face = looks.get(ID)!.face!;
  expect(face).toMatch(/^own:[0-9a-f]{64}$/);
  act(() => learnProjects([{ ...PROJECT, look: looks.get(ID) }]));
  await settle();
  expect(side().querySelector('img')?.getAttribute('src')).toContain(encodeURIComponent(face));
  await press($(`[data-pmore="${ID}"]`)!);
  await press($('[data-project-action="picture"]')!);
  await click($('[data-animate-undo]'));
  expect(picks.at(-1)).toEqual({ look: { hue: hueOf(ID), face: 'set:dcss/orc' } });
});
