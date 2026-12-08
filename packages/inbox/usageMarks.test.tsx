/**
 * The `ui` usage facts' listener (usageMarks.ts) on the real controls: a person's press on a listed control counts its
 * fact once a UTC day; a script's click, a disabled control or a press outside the table counts nothing; Enter on a
 * Base UI menu item (whose click Base UI dispatches from a script, so it is not trusted) counts by its keydown; the
 * listener never throws into the page. Every selector of the table is also checked against the source by
 * usageMarksSource.test.ts; here the ones these surfaces draw are checked against what they really render.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no `isTrusted` (every
 * event reads as not a person's), so the tests pass their own `trusted` (the page's is `isTrusted`), and one test
 * checks the page's own refuses a dispatched event.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';
import { indexQuestionBlocks } from '@plannotator/core/question-block';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { GroupBand } = (hasDom ? await import('./components/GroupBand') : {}) as typeof import('./components/GroupBand');
const { BlockRenderer } = (hasDom ? await import('@plannotator/ui/components/BlockRenderer') : {}) as typeof import('@plannotator/ui/components/BlockRenderer');
const { parseMarkdownToBlocks } = (hasDom ? await import('@plannotator/ui/utils/parser') : {}) as typeof import('@plannotator/ui/utils/parser');
const marks = (hasDom ? await import('./usageMarks') : {}) as typeof import('./usageMarks');
const { setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let stop: (() => void) | null = null;
let counted: UsageWindowFact[] = [];
const anyEvent = () => true;

beforeEach(() => {
  if (!hasDom) return;
  marks.resetUsageMarksForTests();
  counted = [];
});

afterEach(() => {
  stop?.();
  stop = null;
  act(() => root?.unmount());
  root = null;
  if (hasDom) document.body.innerHTML = '';
});

function listen(trusted: ((event: Event) => boolean) | 'the page' = anyEvent, count: (fact: UsageWindowFact) => void = (f) => counted.push(f)) {
  stop = marks.installUsageMarks(document, count, trusted === 'the page' ? {} : { trusted });
  // Only the presses: the window's own facts (opened, phone, sidebar) are their own test.
  counted = [];
}

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<SidebarProvider>{node}</SidebarProvider>));
  return host;
}

const selectorOf = (fact: UsageWindowFact) => marks.USE_MARKS.find(([f]) => f === fact)![1];
const noop = () => {};
const folder = { id: 'prj_harbor', key: 'harbor-abc123', name: 'harbor', root: '/work/harbor', created_at: '2026-10-14T10:00:00.000Z', threads: 3, unread: 1, listed: 3, archived: 0 };

function sidebar(): HTMLElement {
  return mount(
    <Sidebar
      page="inbox"
      projectId={null}
      inboxCount={2}
      projects={[folder as never]}
      projectCounts={new Map([[folder.id, 1]])}
      update={null}
      restarting={false}
      updated={null}
      onInbox={noop}
      onProject={noop}
      onSettings={noop}
      onUpdate={noop}
      onWhatsNew={noop}
      onSearch={noop}
      onCompose={noop}
      onBoard={noop}
      onPulls={noop}
      onArtifacts={noop}
      draftsCount={1}
      onDrafts={noop}
      onFeedback={noop}
      onTour={noop}
      onProjectAction={noop}
      onProjectRename={async () => true}
      onProjectPicture={async () => true}
      onProjectNewSession={noop}
      projectCanStart={() => true}
    />,
  );
}

/** Each fact's control in `host`, pressed: what counted. */
function pressEach(host: HTMLElement, facts: UsageWindowFact[]): UsageWindowFact[] {
  const missing = facts.filter((f) => !host.querySelector(selectorOf(f)));
  expect(missing).toEqual([]);
  for (const f of facts) act(() => host.querySelector<HTMLElement>(selectorOf(f))!.click());
  return counted;
}

test.skipIf(!hasDom)('the sidebar: each listed control it draws is found by its selector and a press counts its own fact, once a day', () => {
  listen();
  const host = sidebar();
  const facts: UsageWindowFact[] = ['ui.nav.search', 'ui.nav.compose', 'ui.nav.inbox', 'ui.nav.board', 'ui.nav.reviews', 'ui.nav.artifacts', 'ui.nav.drafts', 'ui.nav.settings', 'ui.nav.project', 'ui.nav.project_new', 'ui.nav.help'];
  expect(pressEach(host, facts)).toEqual(facts);
  // A second press of each the same day counts nothing more.
  pressEach(host, facts);
  expect(counted).toEqual(facts);
});

test.skipIf(!hasDom)("a project's menu and the Help menu (Base UI menus in portals): their items count, and Enter on an item counts by its keydown", async () => {
  // Only keydowns are "a person's": Base UI's own click after Enter (dispatched from a script) must not be what counts.
  const clicks: EventTarget[] = [];
  const onClick = (e: Event) => void clicks.push(e.target!);
  document.addEventListener('click', onClick, true);
  listen((event) => event.type === 'keydown');
  const host = sidebar();
  await act(async () => host.querySelector<HTMLElement>('[data-pmore]')!.click());
  const archiveAll = document.querySelector<HTMLElement>(selectorOf('ui.nav.project_archive_all'))!;
  expect(archiveAll).not.toBeNull();
  // (Set icon shows only while project marks are on: the source check covers it.)
  expect((['ui.nav.project_rename', 'ui.nav.project_read_all'] as const).filter((f) => !document.querySelector(selectorOf(f)))).toEqual([]);
  archiveAll.focus();
  await act(async () => archiveAll.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  expect(counted).toEqual(['ui.nav.project_archive_all']);
  // Base UI answered the Enter with a click of its own, which is not trusted in a browser either.
  // (useButton's dispatchClickWithModifiers: `target.dispatchEvent(new PointerEvent('click'))`, so `isTrusted` is false.)
  expect(clicks.at(-1)).toBe(archiveAll);
  document.removeEventListener('click', onClick, true);
  // Space on a menu item counts too; a letter key does not.
  const help = host.querySelector<HTMLElement>(selectorOf('ui.nav.help'))!;
  await act(async () => help.click());
  const tour = document.querySelector<HTMLElement>(selectorOf('ui.nav.help_tour'))!;
  expect(document.querySelector(selectorOf('ui.nav.help_feedback'))).not.toBeNull();
  tour.focus();
  await act(async () => tour.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })));
  expect(counted).toEqual(['ui.nav.project_archive_all']);
  await act(async () => tour.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })));
  expect(counted).toEqual(['ui.nav.project_archive_all', 'ui.nav.help_tour']);
  // Enter on a plain button is the browser's own (trusted) click, not a keydown count.
  const settings = host.querySelector<HTMLElement>(selectorOf('ui.nav.settings'))!;
  await act(async () => settings.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  expect(counted).toEqual(['ui.nav.project_archive_all', 'ui.nav.help_tour']);
});

test.skipIf(!hasDom)("a question's foot (packages/ui's card, as the Inbox draws it): Add note, Skip, Accept recommended and Other each count", async () => {
  listen();
  const markdown = ':::question\nWhere should losing versions be kept?\n\n- [ ] Local only\n- [ ] Server-side per user\n\nRecommended: Local only\n:::\n';
  const blocks = parseMarkdownToBlocks(markdown);
  const index = indexQuestionBlocks(blocks);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <div>
        {blocks.map((block) => {
          const question = index.find((q) => q.blockId === block.id);
          return <BlockRenderer key={block.id} block={block} question={question} questionTotal={index.length} onAnswerQuestion={noop} />;
        })}
      </div>,
    ),
  );
  const facts: UsageWindowFact[] = ['ui.ask.note', 'ui.ask.skip', 'ui.ask.other', 'ui.ask.accept'];
  for (const f of facts) {
    const el = host.querySelector<HTMLElement>(selectorOf(f));
    expect({ f, found: el !== null }).toEqual({ f, found: true });
    await act(async () => el!.click());
  }
  expect([...counted].sort()).toEqual([...facts].sort());
});

test.skipIf(!hasDom)("a list group's heading counts as folding a group", () => {
  listen();
  const host = mount(
    <GroupBand open onToggle={noop}>
      Waiting on you
    </GroupBand>,
  );
  expect(pressEach(host, ['ui.list.section_fold'])).toEqual(['ui.list.section_fold']);
});

test.skipIf(!hasDom)("the page's own rule: a click a script dispatches is not a person's, so it counts nothing", () => {
  listen('the page');
  const host = sidebar();
  const inbox = host.querySelector(selectorOf('ui.nav.inbox'))!;
  act(() => void inbox.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  inbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(counted).toEqual([]);
});

test.skipIf(!hasDom)('a disabled control, a press outside the table, and a press on text inside a control', () => {
  listen();
  document.body.innerHTML = `
    <button data-thread-close="" disabled><span id="a">x</span></button>
    <div role="menuitem" data-thread-archive-item="" aria-disabled="true" id="b">Archive</div>
    <div role="menuitem" data-thread-rename-item="" data-disabled="" id="c">Rename</div>
    <button id="d" data-unlisted="">Elsewhere</button>
    <div data-thread-menu=""><div role="menuitem" data-copy-item="thread-link"><span id="e">Copy link</span></div></div>
    <div data-message-menu=""><div role="menuitem" data-copy-item="thread" id="f">Copy thread</div></div>`;
  for (const id of ['a', 'b', 'c', 'd']) document.getElementById(id)!.click();
  expect(counted).toEqual([]);
  // The nearest listed control counts, from a word inside it; the same item in a message's menu is a message's copy.
  document.getElementById('e')!.click();
  document.getElementById('f')!.click();
  expect(counted).toEqual(['ui.tmenu.copy_link', 'ui.msg.copy']);
  // The facts' values are never read: another link's copy is the same fact, and counted once.
  expect(marks.usedFactAt(document.getElementById('e'))).toBe('ui.tmenu.copy_link');
  expect(marks.usedFactAt(document.body)).toBeNull();
  expect(marks.usedFactAt(null)).toBeNull();
});

test.skipIf(!hasDom)('a count that throws never reaches the page, and the press still does its work', () => {
  listen(anyEvent, () => {
    throw new Error('count failed');
  });
  let opened = 0;
  document.body.innerHTML = '<button data-thread-close="">Close</button>';
  document.querySelector('button')!.addEventListener('click', () => opened++);
  expect(() => document.querySelector<HTMLElement>('button')!.click()).not.toThrow();
  expect(opened).toBe(1);
});

test.skipIf(!hasDom)('once a UTC day per fact: the next day counts it again', () => {
  const day = Date.parse('2026-12-07T23:59:00Z');
  expect(marks.firstUseToday('ui.head.close', day)).toBe(true);
  expect(marks.firstUseToday('ui.head.close', day + 30_000)).toBe(false);
  expect(marks.firstUseToday('ui.head.close', day + 120_000)).toBe(true);
});

test.skipIf(!hasDom)('a window says it opened, and whether it opened in the phone layout or with the sidebar folded away', () => {
  const realMatch = window.matchMedia;
  const kept = new Map<string, string>([['plannotator-inbox-sidebar-open', 'false']]);
  try {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, addEventListener: noop, removeEventListener: noop })) as unknown as typeof window.matchMedia;
    setStorageBackend({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) });
    const seen: UsageWindowFact[] = [];
    stop = marks.installUsageMarks(document, (f) => seen.push(f));
    expect(seen).toEqual(['inbox.window.opened', 'inbox.window.phone', 'inbox.look.sidebar_collapsed']);
    // A wide window with the sidebar open: only that it opened (and not twice the same day).
    stop();
    marks.resetUsageMarksForTests();
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: noop, removeEventListener: noop })) as unknown as typeof window.matchMedia;
    kept.set('plannotator-inbox-sidebar-open', 'true');
    const wide: UsageWindowFact[] = [];
    stop = marks.installUsageMarks(document, (f) => wide.push(f));
    expect(wide).toEqual(['inbox.window.opened']);
  } finally {
    window.matchMedia = realMatch;
    resetStorageBackend();
  }
});
