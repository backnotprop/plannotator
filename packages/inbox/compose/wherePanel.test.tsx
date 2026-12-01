/**
 * New message's where panel (WherePanel.tsx, approval "new-message-launcher-v3", V3 · Panel): projects as two-line rows
 * (name, path) with the one To names checked; "New scratch folder" and "Another folder…" in the foot, walked after the
 * list; with another computer linked, a rail on the left whose computer the list and the foot show; words in the
 * filter find across every computer, each under its name. The failures this catches: a rail that does not change the
 * list, the foot showing another computer's places, the keys walking rows that are not drawn, and a computer's name
 * no longer finding its projects.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No fetch: no git URL is typed.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_SCRATCH_PICK } from '@plannotator/core/inbox-scratch';
import type { FolderGroup, FolderMenuProps } from './useFolderMenu';

const hasDom = typeof document !== 'undefined';
const { WherePanel } = (hasDom ? await import('./WherePanel') : {}) as typeof import('./WherePanel');

const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
let root: Root | null = null;
let host: HTMLElement | null = null;
let picked: string[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  picked = [];
  if (hasDom) document.body.innerHTML = '';
});

const project = (id: string, name: string, root: string) => ({ id, name, root, exists: true });
const STUDIO: FolderGroup = {
  machine: null,
  name: 'Studio',
  quiet: 'this computer',
  home: '/Users/ada',
  projects: [project('prj_harbor', 'harbor', '/Users/ada/code/harbor'), project('prj_fern', 'fern-api', '/Users/ada/code/fern-api')],
  last: null,
  scratch: { folder: '~/scratch/harbor-deploy-notes', root: '~/scratch', trusted: true, agentName: 'Claude Code' },
  notice: null,
};
const LAPTOP_GROUP: FolderGroup = {
  machine: LAPTOP,
  name: 'Laptop',
  quiet: null,
  home: '/Users/ada',
  projects: [project('prj_ledger', 'ledger', '/Users/ada/work/ledger')],
  last: null,
  scratch: { folder: '~/work/scratch/harbor-deploy-notes', root: '~/work/scratch', trusted: true, agentName: 'Claude Code' },
  notice: null,
};

function mount(over: Partial<FolderMenuProps> = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const props: FolderMenuProps = {
    projects: STUDIO.projects,
    selected: 'prj_harbor',
    home: '/Users/ada',
    phone: false,
    scratch: STUDIO.scratch,
    onScratch: (machine) => picked.push(`scratch:${machine ?? 'self'}`),
    onPick: (p, machine) => picked.push(`${machine ?? 'self'}:${p.id}`),
    onFolder: () => {},
    onClose: () => picked.push('closed'),
    ...over,
  };
  act(() => {
    root = createRoot(host!);
    root.render(<WherePanel {...props} />);
  });
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const options = () => all('.ib-pnl-main [data-compose-folder-option]').map((r) => `${r.getAttribute('data-compose-folder-machine') ?? 'self'}:${r.getAttribute('data-compose-folder-option')}`);
const input = () => document.querySelector<HTMLInputElement>('[data-compose-panel="where"] input')!;
const key = (k: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const type = (words: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), words);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });

test.skipIf(!hasDom)('one computer: two-line project rows, the one To names checked, the places in the foot after the list', () => {
  mount();
  expect(document.querySelector('.ib-pnl-rail')).toBeNull();
  expect(options()).toEqual(['self:prj_harbor', 'self:prj_fern']);
  const harbor = document.querySelector('[data-compose-folder-option="prj_harbor"]')!;
  expect(harbor.querySelector('.ib-pnl-title')!.textContent).toBe('harbor');
  expect(harbor.querySelector('.ib-pnl-sub')!.textContent).toContain('harbor');
  expect(harbor.hasAttribute('data-current')).toBe(true);
  expect(all('[data-current]')).toHaveLength(1);
  // The foot: New scratch folder with the folder a Send makes, then Another folder…, both options of the projects' list.
  const foot = document.querySelector('.ib-pnl-foot')!;
  expect(foot.querySelector(`[data-compose-folder-option="${INBOX_SCRATCH_PICK}"]`)!.textContent).toContain('~/scratch/harbor-deploy-notes');
  expect(foot.querySelector('[data-compose-folder-other="self"]')!.textContent).toBe('Another folder…');
  // ↓ from harbor: fern-api, then the foot's scratch; Enter picks it.
  key('ArrowDown');
  key('ArrowDown');
  key('Enter');
  expect(picked).toEqual(['scratch:self']);
});

test.skipIf(!hasDom)('linked: the rail picks the computer the list and the foot show; its foot drops "on <computer>"', () => {
  mount({ groups: [STUDIO, LAPTOP_GROUP] });
  expect(all('[data-compose-rail]').map((r) => r.textContent)).toEqual(['Studiothis computer', 'Laptop']);
  expect(options()).toEqual(['self:prj_harbor', 'self:prj_fern']);
  act(() => document.querySelector<HTMLElement>(`[data-compose-rail="${LAPTOP}"]`)!.click());
  expect(options()).toEqual([`${LAPTOP}:prj_ledger`]);
  expect(document.querySelector('.ib-pnl-foot [data-compose-folder-option]')!.getAttribute('data-compose-folder-machine')).toBe(LAPTOP);
  const other = document.querySelector<HTMLElement>(`.ib-pnl-foot [data-compose-folder-other="${LAPTOP}"]`)!;
  expect(other.textContent).toBe('Another folder…');
  expect(other.getAttribute('aria-label')).toBe('Another folder on Laptop');
  // ← to the rail, ↑ back to Studio: the list follows the rail as the keys move.
  key('ArrowLeft');
  key('ArrowUp');
  expect(options()).toEqual(['self:prj_harbor', 'self:prj_fern']);
  key('ArrowRight');
  key('Enter');
  expect(picked).toEqual(['self:prj_harbor']);
});

test.skipIf(!hasDom)('linked: the rail opens with its caption, "Computer", on the line the who panel\'s columns start on; one computer has no rail and no caption', () => {
  mount({ groups: [STUDIO, LAPTOP_GROUP] });
  const rail = document.querySelector('.ib-pnl-rail')!;
  expect(rail.firstElementChild!.className).toBe('ib-pnl-cap');
  expect(rail.firstElementChild!.textContent).toBe('Computer');
  expect(rail.getAttribute('aria-label')).toBe('Computer');
  act(() => root?.unmount());
  mount();
  expect(all('.ib-pnl-cap')).toHaveLength(0);
});

test.skipIf(!hasDom)('a scratch folder not trusted yet says why on a visible second line of its foot item, and in its name', () => {
  mount({ scratch: { folder: '~/scratch/harbor-deploy-notes', root: '~/scratch', trusted: false, agentName: 'Claude Code' } });
  const item = document.querySelector<HTMLElement>(`.ib-pnl-foot [data-compose-folder-option="${INBOX_SCRATCH_PICK}"]`)!;
  const why = "Claude Code doesn't trust ~/scratch yet. Your first Send asks you to trust it once; after that every scratch folder there starts.";
  // One item (the foot keeps one row of items), two lines: the second is the reason, drawn, not only a tooltip.
  expect(all('.ib-pnl-foot > [role="option"]')).toHaveLength(2);
  expect(item.querySelector('[data-compose-scratch-hint]')!.textContent).toBe(why);
  expect(item.textContent).toContain('New scratch folder · trust it once');
  expect(item.getAttribute('aria-label')).toBe(`New scratch folder in ~/scratch. ${why}`);
  // Trusted: one line, no reason.
  act(() => root?.unmount());
  mount();
  expect(all('[data-compose-scratch-hint]')).toHaveLength(0);
});

test.skipIf(!hasDom)("linked: a computer's name in the filter finds its projects, under its name, whichever the rail shows", () => {
  mount({ groups: [STUDIO, LAPTOP_GROUP] });
  type('laptop');
  // Its project, and (another computer's places stay under its name, as the menu's groups had them) its scratch row.
  expect(options()).toEqual([`${LAPTOP}:prj_ledger`, `${LAPTOP}:${INBOX_SCRATCH_PICK}`]);
  expect(all('[data-compose-folder-group]').map((g) => g.textContent)).toEqual(['Laptop']);
  key('Enter');
  expect(picked).toEqual([`${LAPTOP}:prj_ledger`]);
});
