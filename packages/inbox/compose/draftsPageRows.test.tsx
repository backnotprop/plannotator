/**
 * The Drafts page's rows (the owner, 2026-12-01: lighter and sized as the rest of the Inbox, but keep the bold title):
 *
 *  - Only a session that has ended is shown, once, at the row's right ("That session ended"). A live session draws
 *    nothing there, and a draft with no agent neither (its line 1 says "No agent"): no "is live", no "No agent chosen".
 *  - Delete is the same control: named "Delete draft: <subject>", in the tab order, always shown, and it deletes.
 *  - The title is the row's bold line; the start of the words is a line of its own under it, never on the title's.
 *  - A draft with neither words nor a typed thread name reads quieter than a written one: the grey at the text weight,
 *    never a bold title. One with only a typed name is called by that name.
 *
 * The page's real `.ib-draft…` rules are loaded (single-line rules; happy-dom has no layout and no hover).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DraftView } from '../api';

const hasDom = typeof document !== 'undefined';
const { DraftsPage } = (hasDom ? await import('./DraftsPage') : {}) as typeof import('./DraftsPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

let root: Root | null = null;
let host: HTMLElement | null = null;
let sheet: HTMLStyleElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  sheet?.remove();
  root = null;
  host = null;
  sheet = null;
});

/** The page's own one-line rules for the rows, with the two text colours named so they compare. */
function draftRules(): string {
  const css = readFileSync(join(import.meta.dir, '..', 'inbox.css'), 'utf8');
  const rows = css
    .split('\n')
    .filter((line) => /^(\.pn-inbox |\.ib-drafts )?\.ib-draft[-\s.:[>{]/.test(line) && !line.includes(':has('))
    .join('\n');
  return `.pn-inbox { --foreground: rgb(20, 20, 20); --muted-foreground: rgb(120, 120, 120); --success: rgb(0, 128, 0); }\n${rows}`;
}

const AT = '2026-11-28T15:45:00.000Z';
const draft = (id: string, over: Partial<DraftView>): DraftView => ({
  v: 1,
  id,
  created_at: AT,
  updated_at: AT,
  body: '',
  to: null,
  project: { id: null, root: '/work/harbor', name: 'harbor' },
  files: [],
  status: 'none',
  ...over,
});
const toClaude = (session: string) => ({ host: 'claude-code', session, project_root: '/work/harbor', project_name: 'harbor', started_at: '2026-11-28T09:10:00.000Z' });

const LIVE = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AB01', { body: 'Harbor deploy notes\n\nKeep the Friday window.', to: toClaude('ses-live'), status: 'live' });
const ENDED = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AB02', { body: 'Re-run the ledger export', to: toClaude('ses-gone'), status: 'ended' });
const NONE = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AB03', { body: 'Ask Bob Tully about the staging certificate' });
const EMPTY = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AB04', { body: '' });
const NAMED = draft('drf_01M4XZ7Q2V8D9C1X5RZ3N0AB05', { body: '', thread_name: 'Harbor certificates' });

function render(drafts: DraftView[], onDelete: (d: DraftView) => void = () => {}, onOpen: (d: DraftView) => void = () => {}): HTMLElement {
  sheet = document.createElement('style');
  sheet.textContent = draftRules();
  document.head.append(sheet);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <DraftsPage drafts={drafts} error={null} phone={false} onOpen={onOpen} onDelete={onDelete} onCompose={() => {}} />
        </div>
      </SidebarProvider>,
    ),
  );
  return host;
}

const rowOf = (el: HTMLElement, d: DraftView) => el.querySelector<HTMLElement>(`[data-draft-id="${d.id}"]`)!;

test.skipIf(!hasDom)('only a session that has ended is shown, once; a live session or no agent says nothing more', () => {
  const el = render([LIVE, ENDED, NONE]);
  const live = rowOf(el, LIVE);
  expect(live.querySelector('[data-draft-chip]')).toBeNull();
  expect(live.querySelector('.ib-draft-meta')!.textContent).not.toContain('is live');
  // The row's name says what is shown, no more: "That session ended" when it is drawn, never "is live" or
  // "No agent chosen".
  const name = (d: DraftView) => rowOf(el, d).querySelector('.ib-draft-open')!.getAttribute('aria-label')!;
  expect(name(LIVE)).toStartWith('Open draft: Harbor deploy notes. Saved ');
  expect(name(ENDED)).toStartWith('Open draft: Re-run the ledger export. That session ended. Saved ');
  expect(name(NONE)).toStartWith('Open draft: Ask Bob Tully about the staging certificate. Saved ');
  for (const d of [LIVE, ENDED, NONE]) {
    expect(name(d)).not.toContain('is live');
    expect(name(d)).not.toContain('No agent chosen');
  }
  // Whom it is for stays on line 1, in its words, the start time included.
  expect(live.querySelector('.ib-draft-to')!.textContent).toStartWith('To Claude Code in harbor · started ');
  const ended = rowOf(el, ENDED);
  expect(ended.querySelectorAll('[data-draft-chip]').length).toBe(1);
  expect(ended.querySelector('[data-draft-chip]')!.textContent).toBe('That session ended');
  const none = rowOf(el, NONE);
  expect(none.querySelector('[data-draft-chip]')).toBeNull();
  expect(none.textContent).not.toContain('No agent chosen');
  expect(none.querySelector('.ib-draft-to')!.textContent).toBe('No agent · harbor');
});

test.skipIf(!hasDom)('Delete is the same control: named for its draft, in the tab order, never taken out of the page, and it deletes that draft', () => {
  const deleted: string[] = [];
  const opened: string[] = [];
  const el = render([LIVE, NONE], (d) => deleted.push(d.id), (d) => opened.push(d.id));
  const del = rowOf(el, NONE).querySelector<HTMLButtonElement>('[data-draft-delete]')!;
  expect(del.getAttribute('aria-label')).toBe('Delete draft: Ask Bob Tully about the staging certificate');
  expect(del.tabIndex).toBe(0);
  expect(del.disabled).toBe(false);
  // Always shown: never hidden, never faded out until hover.
  const look = getComputedStyle(del);
  expect(look.display).not.toBe('none');
  expect(look.visibility).not.toBe('hidden');
  expect(look.opacity).not.toBe('0');
  act(() => del.click());
  expect(deleted).toEqual([NONE.id]);
  // Deleting never opens the draft; the row's own button does.
  expect(opened).toEqual([]);
  act(() => rowOf(el, LIVE).querySelector<HTMLButtonElement>('.ib-draft-open')!.click());
  expect(opened).toEqual([LIVE.id]);
});

test.skipIf(!hasDom)("the row's rules stay on the Drafts page: the video rail's draft dot, also `.ib-draft`, is left alone", () => {
  const el = render([NONE]);
  expect(getComputedStyle(rowOf(el, NONE)).position).toBe('relative');
  const dot = document.createElement('span');
  dot.className = 'ib-vdot ib-draft';
  el.querySelector('.pn-inbox')!.append(dot);
  const look = getComputedStyle(dot);
  expect(look.position).not.toBe('relative');
  expect(look.display).not.toBe('flex');
});

test.skipIf(!hasDom)('a draft with no words and no thread name reads quieter than a written one: the grey, at the text weight, never a bold title', () => {
  const el = render([NONE, EMPTY]);
  const written = rowOf(el, NONE).querySelector<HTMLElement>('.ib-draft-s')!;
  const empty = rowOf(el, EMPTY).querySelector<HTMLElement>('.ib-draft-s')!;
  expect(empty.textContent).toBe('New thread');
  expect(empty.tagName).not.toMatch(/^H\d$/);
  expect(Number(getComputedStyle(empty).fontWeight)).toBeLessThan(600);
  expect(Number(getComputedStyle(written).fontWeight)).toBe(600);
  expect(getComputedStyle(empty).color).toBe('rgb(120, 120, 120)');
  expect(getComputedStyle(written).color).toBe('rgb(20, 20, 20)');
});

test.skipIf(!hasDom)('a draft with only a typed thread name is called by it, as a written one is: its title, its row and its Delete', () => {
  const el = render([NAMED]);
  const title = rowOf(el, NAMED).querySelector<HTMLElement>('.ib-draft-s')!;
  expect(title.textContent).toBe('Harbor certificates');
  expect(Number(getComputedStyle(title).fontWeight)).toBe(600);
  expect(rowOf(el, NAMED).querySelector('.ib-draft-open')!.getAttribute('aria-label')).toStartWith('Open draft: Harbor certificates. Saved ');
  expect(rowOf(el, NAMED).querySelector('[data-draft-delete]')!.getAttribute('aria-label')).toBe('Delete draft: Harbor certificates');
});

test.skipIf(!hasDom)("the title is the row's bold line, and the start of the text after the first line is a line of its own under it, only when there is such text", () => {
  const el = render([LIVE, NONE]);
  const live = rowOf(el, LIVE);
  const title = live.querySelector<HTMLElement>('.ib-draft-s')!;
  const words = live.querySelector<HTMLElement>('.ib-draft-sn')!;
  expect(title.textContent).toBe('Harbor deploy notes');
  // The wide list row's unread title: 14.5 px at 600.
  expect(Number(getComputedStyle(title).fontWeight)).toBe(600);
  expect(getComputedStyle(title).fontSize).toBe('14.5px');
  expect(words.textContent).toBe('Keep the Friday window.');
  // A line of its own: the title's sibling in a column, not inside the title's line, one line cut with "…".
  const lines = title.parentElement!;
  expect(words.parentElement).toBe(lines);
  expect(title.contains(words)).toBe(false);
  expect(getComputedStyle(lines).display).toBe('flex');
  expect(getComputedStyle(lines).flexDirection).toBe('column');
  expect(getComputedStyle(words).whiteSpace).toBe('nowrap');
  expect(getComputedStyle(words).textOverflow).toBe('ellipsis');
  // Only the saved time shares the title's height, at the right, outside the lines.
  expect(lines.textContent).not.toContain('Saved');
  expect(live.querySelector('.ib-draft-when')!.textContent).toStartWith('Saved ');
  // Words that are only the title draw no grey line.
  expect(rowOf(el, NONE).querySelector('.ib-draft-sn')).toBeNull();
});
