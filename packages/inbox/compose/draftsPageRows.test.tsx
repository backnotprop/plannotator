/**
 * The Drafts page's rows on the Inbox list's design (the owner, 2026-12-01: "condense and compact down"):
 *
 *  - A draft addressed to a session says once whether that session is live or has ended, at the row's end; a draft
 *    with no agent says nothing there (its line 1 says "No agent"), so "No agent chosen" is never drawn.
 *  - Delete is the same control: named "Delete draft: <subject>", in the tab order, and it deletes. Its look waits
 *    for hover or focus on a computer, so the page's rules may fade it but never take it out of the page.
 *  - A draft with no words yet reads quieter than a written one: the preview's grey, never a heavy title.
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
    .filter((line) => /^(\.pn-inbox )?\.ib-draft[-\s.:[>{]/.test(line) && !line.includes(':has('))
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

test.skipIf(!hasDom)("a draft addressed to a session says once that it is live or has ended; one with no agent says nothing more", () => {
  const el = render([LIVE, ENDED, NONE]);
  const live = rowOf(el, LIVE);
  expect(live.querySelectorAll('[data-draft-chip]').length).toBe(1);
  expect(live.querySelector('[data-draft-chip]')!.textContent).toBe('Claude Code is live');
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
  const look = getComputedStyle(del);
  expect(look.display).not.toBe('none');
  expect(look.visibility).not.toBe('hidden');
  act(() => del.click());
  expect(deleted).toEqual([NONE.id]);
  // Deleting never opens the draft; the row's own button does.
  expect(opened).toEqual([]);
  act(() => rowOf(el, LIVE).querySelector<HTMLButtonElement>('.ib-draft-open')!.click());
  expect(opened).toEqual([LIVE.id]);
});

test.skipIf(!hasDom)('a draft with no words yet reads quieter than a written one: the grey, at the text weight, never a heavy title', () => {
  const el = render([NONE, EMPTY]);
  const written = rowOf(el, NONE).querySelector<HTMLElement>('.ib-draft-s')!;
  const empty = rowOf(el, EMPTY).querySelector<HTMLElement>('.ib-draft-s')!;
  expect(empty.textContent).toBe('(no words yet)');
  expect(empty.tagName).not.toMatch(/^H\d$/);
  const weight = Number(getComputedStyle(empty).fontWeight);
  expect(weight).toBeLessThan(600);
  expect(Number(getComputedStyle(written).fontWeight)).toBeLessThan(600);
  expect(getComputedStyle(empty).color).toBe('rgb(120, 120, 120)');
  expect(getComputedStyle(written).color).toBe('rgb(20, 20, 20)');
});
