/**
 * Tags stay out of sight until the person uses them (the owner, 2026-12-08: "We could hide tags until one person
 * purposely uses them"; `tagsUsed` in threadTags.ts, wired in useThreadTagsHost.ts). Until then the thread's ⋯ is the
 * one place that offers Add tag; the row's right-click menu, the picks' Add tag, the project ⋯'s Add tag, "Show tag
 * colors" and the sidebar's Tags section (and with it its Customize line) wait for the first tag. From then on every
 * surface shows as it did before.
 *
 * The failures this catches: a fresh Inbox offering tags in every menu again; the one entry point lost (tags removed,
 * not hidden); a tag an agent made for a Board card counting as the person's use; the surfaces not coming back once the
 * person makes a tag, tags a thread or tags a project; and a person who already has tags losing any surface.
 *
 * The host is the window's own (`useThreadTagsHost`), fed lists as the server sends them; the menus are the real ones.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no fetch.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxInitiative, InboxListRow, InboxThread } from '@plannotator/core/inbox-types';
import type { ProjectFolder } from './api';
import type { MachinesModel } from './machines';
import { tagsUsed, type ThreadTagsHost } from './threadTags';

const hasDom = typeof document !== 'undefined';
const { ThreadRowMenu } = (hasDom ? await import('./components/RowMenu') : {}) as typeof import('./components/RowMenu');
const { ThreadMore } = (hasDom ? await import('./components/CopyMenus') : {}) as typeof import('./components/CopyMenus');
const { useBulkTagsShown } = (hasDom ? await import('./components/BulkTags') : {}) as typeof import('./components/BulkTags');
const { useProjectTagSwap } = (hasDom ? await import('./components/ProjectTagMenu') : {}) as typeof import('./components/ProjectTagMenu');
const { ThreadTagsContext } = (hasDom ? await import('./threadTags') : {}) as typeof import('./threadTags');
const { useThreadTagsHost } = (hasDom ? await import('./useThreadTagsHost') : {}) as typeof import('./useThreadTagsHost');

const tag = (id: string, name: string, by: 'person' | 'agent' = 'person'): InboxInitiative =>
  ({ id, name, created_at: '2026-12-01T09:00:00.000Z', created_by: by === 'person' ? { kind: 'person' } : { kind: 'agent', host: 'claude-code', session: 's', name: 'Claude Code' }, updated_at: '2026-12-01T09:00:00.000Z', deleted_at: null }) as InboxInitiative;
const RELEASE = tag('ini_release', 'Release');
const CARD_ONLY = tag('ini_card', 'Spring tides', 'agent');
const row = (id: string, project: string, tags: string[] = []) =>
  ({ thread_id: id, subject: `Fix the berth scheduler ${id}`, section: 'new', unseen: 0, answered_not_sent: false, resolved_at: null, read_at: null, project: { id: `prj_${project}`, name: project }, tags }) as unknown as InboxListRow;
const project = (name: string, tags?: string[]) =>
  ({ id: `prj_${name}`, name, key: name, root: `/src/${name}`, created_at: '2026-11-01T00:00:00.000Z', threads: 1, unread: 0, listed: 1, archived: 0, ...(tags ? { tags } : {}) }) as ProjectFolder;
const MACHINES: MachinesModel = { self: null, all: [], linked: [], names: new Map(), away: new Set() };
const COLOURS = { show: true, show_at: null, recent: [] };
const THREAD = { thread_id: 'msg_a', subject: 'Fix the berth scheduler msg_a', messages: [], project: { id: 'prj_harbor', name: 'harbor' } } as unknown as InboxThread;

interface World {
  tags: InboxInitiative[];
  rows: InboxListRow[];
  projects?: ProjectFolder[];
  openRow?: InboxListRow | null;
  /** The list's `tags_used`: the Inbox's mark that the person used tags. */
  usedMark?: boolean;
}

/** What the window's host says beyond the menus: the sidebar section, "Show tag colors". */
interface Seen {
  host: ThreadTagsHost | null;
  sidebarShown: boolean;
  colourSwitch: boolean;
  bulk: boolean;
  projectItem: boolean;
}

function Probes({ rows, seen }: { rows: InboxListRow[]; seen: Partial<Seen> }) {
  seen.bulk = useBulkTagsShown(rows);
  seen.projectItem = useProjectTagSwap('prj_harbor').item !== null;
  return null;
}

function Window({ world, seen, children }: { world: World; seen: Partial<Seen>; children: ReactNode }) {
  const nothing = () => {};
  const { threadTagsHost, sidebarTags, listColours } = useThreadTagsHost({
    listTags: world.tags,
    across: null,
    routeTag: null,
    machines: MACHINES,
    windowRows: world.rows,
    openRow: world.openRow ?? null,
    latestSections: [],
    rowOf: (id) => world.rows.find((r) => r.thread_id === id),
    showError: nothing,
    showToast: nothing,
    dismissToast: nothing,
    refreshList: async () => {},
    openTag: nothing,
    tagGone: nothing,
    tagColours: COLOURS,
    projects: world.projects ?? [project('harbor'), project('fern-api')],
    usedMark: world.usedMark,
  });
  seen.host = threadTagsHost;
  seen.sidebarShown = sidebarTags?.shown === true;
  seen.colourSwitch = !!listColours?.setShow;
  return (
    <ThreadTagsContext.Provider value={threadTagsHost}>
      <Probes rows={world.rows} seen={seen} />
      {children}
    </ThreadTagsContext.Provider>
  );
}

let root: Root | null = null;
let el: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  el?.remove();
  root = null;
  el = null;
  document.body.innerHTML = '';
});

function Page({ world, seen }: { world: World; seen: Partial<Seen> }) {
  return (
    <Window world={world} seen={seen}>
      <ThreadRowMenu className="ib-lbody" rowOf={(id) => world.rows.find((r) => r.thread_id === id) ?? null} pinnedOf={() => false} canMarkRead={false} held={false} onAction={() => {}} onTarget={() => {}}>
        {world.rows.map((r) => (
          <div key={r.thread_id} data-row={r.thread_id}>
            <button type="button" data-thread-id={r.thread_id}>
              {r.subject}
            </button>
          </div>
        ))}
      </ThreadRowMenu>
      <section className="ib-pane">
        <ThreadMore thread={THREAD} linkOf={() => ''} phone={false} />
      </section>
    </Window>
  );
}

function draw(world: World): Partial<Seen> {
  const seen: Partial<Seen> = {};
  el = document.createElement('div');
  el.className = 'pn-inbox';
  document.body.appendChild(el);
  act(() => {
    root = createRoot(el!);
    root.render(<Page world={world} seen={seen} />);
  });
  return seen;
}

function redraw(world: World, seen: Partial<Seen>) {
  act(() => root!.render(<Page world={world} seen={seen} />));
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

/** The row's right-click menu: is Add tag in it? (Closed again after.) */
async function rowMenuOffersTag(threadId: string): Promise<boolean> {
  const button = document.querySelector(`[data-thread-id="${threadId}"]`)!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }));
  });
  await settle();
  const menu = document.querySelector('[data-row-menu]');
  if (!menu) throw new Error('the row menu did not open');
  const offered = !!menu.querySelector('[data-add-tag-item]');
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    (menu as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  return offered;
}

/** The thread's ⋯: is Add tag in it? (Closed again after.) */
async function threadMenuOffersTag(): Promise<boolean> {
  const more = document.querySelector<HTMLElement>('[data-thread-more]')!;
  await act(async () => {
    more.click();
  });
  await settle();
  const menu = document.querySelector('[data-thread-menu]');
  if (!menu) throw new Error('the thread ⋯ did not open');
  const offered = !!menu.querySelector('[data-add-tag-item]');
  await act(async () => {
    (menu as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  return offered;
}

async function surfaces(seen: Partial<Seen>) {
  return {
    rowMenu: await rowMenuOffersTag('msg_a'),
    threadMore: await threadMenuOffersTag(),
    bulk: seen.bulk,
    projectMenu: seen.projectItem,
    colourSwitch: seen.colourSwitch,
    sidebar: seen.sidebarShown,
  };
}

const ALL_SHOWN = { rowMenu: true, threadMore: true, bulk: true, projectMenu: true, colourSwitch: true, sidebar: true };
const HIDDEN = { rowMenu: false, threadMore: true, bulk: false, projectMenu: false, colourSwitch: false, sidebar: false };

test('the rule: a tag the person made, a thread or the open thread in a tag, a tagged project; never a Board card’s tag alone', () => {
  const rows = [row('msg_a', 'harbor'), row('msg_b', 'ledger')];
  expect(tagsUsed([], rows)).toBe(false);
  expect(tagsUsed([CARD_ONLY], rows)).toBe(false);
  expect(tagsUsed([RELEASE], rows)).toBe(true);
  expect(tagsUsed([CARD_ONLY], [row('msg_a', 'harbor', [CARD_ONLY.id])])).toBe(true);
  expect(tagsUsed([CARD_ONLY], rows, undefined, { open: [CARD_ONLY.id] })).toBe(true);
  expect(tagsUsed([CARD_ONLY], rows, undefined, { projects: [undefined, [CARD_ONLY.id]] })).toBe(true);
  // A deleted tag's id (not among the live tags) is no use.
  expect(tagsUsed([CARD_ONLY], [row('msg_a', 'harbor', ['ini_gone'])], undefined, { open: ['ini_gone'], projects: [['ini_gone']] })).toBe(false);
});

test.skipIf(!hasDom)('a fresh Inbox with no tags: only the thread’s ⋯ offers Add tag; the first tag the person makes brings every surface back', async () => {
  const rows = [row('msg_a', 'harbor'), row('msg_b', 'fern-api')];
  const seen = draw({ tags: [], rows });
  expect(seen.host?.unused).toBe(true);
  expect(await surfaces(seen)).toEqual(HIDDEN);
  // New tag "Release" from that ⋯: the list now carries a tag the person made.
  redraw({ tags: [RELEASE], rows }, seen);
  await settle();
  expect(seen.host?.unused).toBeUndefined();
  expect(await surfaces(seen)).toEqual(ALL_SHOWN);
});

test.skipIf(!hasDom)('a tag an agent made for a Board card is not the person’s use: still hidden', async () => {
  const seen = draw({ tags: [CARD_ONLY], rows: [row('msg_a', 'harbor'), row('msg_b', 'quill-docs')] });
  expect(await surfaces(seen)).toEqual(HIDDEN);
});

test.skipIf(!hasDom)('a thread the person put in a tag, the open thread in one, or a tagged project: everything shows', async () => {
  const plain = [row('msg_a', 'harbor'), row('msg_b', 'ledger')];
  const listed = draw({ tags: [CARD_ONLY], rows: [row('msg_a', 'harbor'), row('msg_b', 'ledger', [CARD_ONLY.id])] });
  expect(listed.host?.unused).toBeUndefined();
  expect(await surfaces(listed)).toEqual(ALL_SHOWN);
  act(() => root!.unmount());
  // The open thread (archived, not listed) in a tag: the sidebar keeps today's rule, the menus show.
  const open = draw({ tags: [CARD_ONLY], rows: plain, openRow: row('msg_z', 'harbor', [CARD_ONLY.id]) });
  expect(await surfaces(open)).toEqual({ ...ALL_SHOWN, sidebar: false });
  act(() => root!.unmount());
  const projects = draw({ tags: [CARD_ONLY], rows: plain, projects: [project('harbor', [CARD_ONLY.id]), project('ledger')] });
  expect(await surfaces(projects)).toEqual({ ...ALL_SHOWN, sidebar: false });
});

test.skipIf(!hasDom)('once used, always: the Inbox’s mark keeps the menus after the last tag is deleted or every tagged thread is archived', async () => {
  const plain = [row('msg_a', 'harbor'), row('msg_b', 'ledger')];
  // The person's only tag deleted: no tag left, the list says the Inbox marked them as having used tags.
  const deleted = draw({ tags: [], rows: plain, usedMark: true });
  expect(deleted.host?.unused).toBeUndefined();
  // No tag to show, so the sidebar's Tags section keeps its own rule.
  expect(await surfaces(deleted)).toEqual({ ...ALL_SHOWN, sidebar: false });
  act(() => root!.unmount());
  // Their only use was putting threads in an agent's Board-card tag, and those threads are archived (not listed).
  const archived = draw({ tags: [CARD_ONLY], rows: plain, usedMark: true });
  expect(await surfaces(archived)).toEqual({ ...ALL_SHOWN, sidebar: false });
  act(() => root!.unmount());
  // Without the mark (an Inbox that never saw the person's tags), the agent's tag alone still hides them.
  const fresh = draw({ tags: [CARD_ONLY], rows: plain, usedMark: false });
  expect(await surfaces(fresh)).toEqual(HIDDEN);
});

test.skipIf(!hasDom)('an open window never hides a surface it showed: a list open on Add tag keeps its host', async () => {
  const plain = [row('msg_a', 'harbor'), row('msg_b', 'ledger')];
  // The person's first tick, drawn at once (the open thread in the tag) before the list read that carries the mark.
  const seen = draw({ tags: [CARD_ONLY], rows: plain, openRow: row('msg_a', 'harbor', [CARD_ONLY.id]) });
  expect(seen.host?.unused).toBeUndefined();
  expect(seen.projectItem).toBe(true);
  // The tick taken back (its write failed), no mark: the project ⋯'s Add tag and the row menu's stay.
  redraw({ tags: [CARD_ONLY], rows: plain, openRow: row('msg_a', 'harbor') }, seen);
  await settle();
  expect(seen.host?.unused).toBeUndefined();
  expect(seen.projectItem).toBe(true);
  expect(await rowMenuOffersTag('msg_a')).toBe(true);
});

test.skipIf(!hasDom)('someone who already has tags sees no change: every surface, and the host carries no hidden mark', async () => {
  const seen = draw({ tags: [RELEASE, tag('ini_docs', 'Docs move')], rows: [row('msg_a', 'harbor', [RELEASE.id]), row('msg_b', 'fern-api')], projects: [project('harbor'), project('fern-api', ['ini_docs'])] });
  expect(seen.host).not.toBeNull();
  expect('unused' in seen.host!).toBe(false);
  expect(await surfaces(seen)).toEqual(ALL_SHOWN);
});

test.skipIf(!hasDom)('opening another listed thread leaves the host as it was; a thread opened off the list still reads its own tags', () => {
  // The host is the value of a context over the whole page: a new one with each thread opened makes React look through
  // all of it for its readers.
  const rows = [row('msg_a', 'harbor', [RELEASE.id]), row('msg_b', 'harbor')];
  const projects = [project('harbor')];
  const world: World = { tags: [RELEASE], rows, projects, openRow: rows[0] };
  const seen = draw(world);
  const first = seen.host;
  redraw({ ...world, openRow: rows[1] }, seen);
  expect(seen.host).toBe(first);
  // Opened from search or a link: the list does not hold it, so its row is the open one's, tags and all.
  const away = row('msg_far', 'harbor', [RELEASE.id]);
  redraw({ ...world, openRow: away }, seen);
  expect(seen.host).not.toBe(first);
  expect(seen.host!.tagsOf('msg_far')).toEqual([RELEASE.id]);
  redraw({ ...world, openRow: { ...away, tags: [] } }, seen);
  expect(seen.host!.tagsOf('msg_far')).toEqual([]);
});
