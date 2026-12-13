/**
 * New message names a running session as the sidebar does, name first (the owner's pick, 2026-12-07: "A · Name
 * first"; compose/sessionNames.tsx). What this catches: To's list or To's button naming a session by something other
 * than the sidebar's order (its own name, else its generated title, else the name of the thread it got first), the
 * agent leading a row that has a name, a cloud agent's name said twice, and a session with no name of any kind losing
 * today's words.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup, InboxComposeProject } from '@plannotator/core/inbox-types';
import { composeGroups, type ComposeTarget } from './model';

const hasDom = typeof document !== 'undefined';
const { ToPicker } = (hasDom ? await import('./ToPicker') : {}) as typeof import('./ToPicker');
const { composeSessionName } = (hasDom ? await import('./sessionNames') : {}) as typeof import('./sessionNames');
const { ToSessionWords } = (hasDom ? await import('./ToSessionWords') : {}) as typeof import('./ToSessionWords');
const { setInboxAgents, withGivenNames } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');

const PROJECT = { id: 'prj_h', name: 'harbor', root: '/home/charlie/projects/harbor' };
const CLOUD = 'cloud.0123456789ab';
const STARTED = '2026-12-07T09:40:00.000Z';
const live = (session: string, host: string, label?: string, root?: string) => ({ session, host, started_at: STARTED, last_seen_at: '2026-12-07T10:00:00.000Z', busy: false, idle_since: null, last_thread: null, ...(label ? { label } : {}), ...(root ? { root } : {}) });
const agent = (session: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id: session,
  session,
  host: 'claude-code',
  project: { id: PROJECT.id, name: PROJECT.name },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-12-07T09:40:00.000Z',
  last_seen_at: '2026-12-07T10:00:00.000Z',
  ...over,
});
const groups = (agents: InboxAgent[]): InboxAgentsGroup[] => [{ agents, total: agents.length, ended_today: 0 }];
const target = (session: string, host = 'claude-code', label?: string): ComposeTarget => ({ ...live(session, host, label), project: PROJECT });

let root: Root | null = null;
let host: HTMLElement | null = null;
let sheet: HTMLStyleElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  sheet?.remove();
  sheet = null;
  setInboxAgents?.(null);
  setSystemTime();
});

function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

test.skipIf(!hasDom)("a session's name in the sidebar's order: a name given in the Inbox, else its own or generated name (the sessions read's label), else its first thread's name; none of them, null", () => {
  const first = { id: 'thr_1', name: 'Berth scheduler' };
  // The sidebar's agents as the window draws them: a name given in the Inbox is the agent's label there.
  const read = withGivenNames(
    groups([agent('ses_given', { label: 'Old host name', first_thread: first }), agent('ses_own', { label: 'Berth scheduler fix', first_thread: first }), agent('ses_thread', { first_thread: first }), agent('ses_bare')]),
    new Map([['ses_given', 'Harbor lights']]),
  );
  expect(composeSessionName(target('ses_given', 'claude-code', 'Old host name'), read)).toBe('Harbor lights');
  // The sessions read's label is its own name, else its generated title (inbox-sessions.ts allLive): it outranks the thread.
  expect(composeSessionName(target('ses_own', 'claude-code', 'Berth scheduler fix'), read)).toBe('Berth scheduler fix');
  expect(composeSessionName(target('ses_thread'), read)).toBe('Berth scheduler');
  // Not in the sidebar's read (yet): the sessions read's name for it; nothing at all: no name.
  expect(composeSessionName(target('ses_new', 'claude-code', 'Docs sidebar'), read)).toBe('Docs sidebar');
  expect(composeSessionName(target('ses_bare'), read)).toBeNull();
  expect(composeSessionName(target('ses_new'), null)).toBeNull();
  // A session the sidebar lists under the id its conversation had before.
  expect(composeSessionName(target('ses_old'), groups([agent('ses_now', { continues: ['ses_old'], first_thread: { id: 'thr_2', name: 'Retry queue backoff' } })]))).toBe('Retry queue backoff');
});

test.skipIf(!hasDom)("To's list leads each named row with the sidebar's name, its agent and project muted after; a cloud agent says \"cloud agent\"; a row with no name is as before", () => {
  setInboxAgents(groups([agent('ses_a', { title: 'Tide window tests', first_thread: { id: 'thr_1', name: 'Harbor docs' } }), agent('ses_b', { first_thread: { id: 'thr_2', name: 'Berth scheduler' } })]));
  const projects: InboxComposeProject[] = [{ project: PROJECT, sessions: [live('ses_a', 'claude-code', 'Tide window tests'), live('ses_b', 'codex'), live('ses_plain', 'claude-code'), live(CLOUD, 'cloud-grok', 'Grok Bot')] }];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const row = (session: string) => host!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`)!;
  const said = (session: string) => [row(session).querySelector('.ib-cp-oa')?.textContent, row(session).querySelector('.ib-cp-om, .ib-cp-op')?.textContent];
  expect(said('ses_a')).toEqual(['Tide window tests', 'Claude Code · harbor']);
  expect(said('ses_b')).toEqual(['Berth scheduler', 'Codex · harbor']);
  expect(said(CLOUD)).toEqual(['Grok Bot', 'cloud agent']);
  expect(row(CLOUD).textContent!.split('Grok Bot').length - 1).toBe(1);
  // No name of any kind: today's row, the agent first, then the project and its folder.
  expect(said('ses_plain')).toEqual(['Claude Code', 'harbor']);
  expect(row('ses_plain').querySelector('.ib-cp-of')?.textContent).toBe('~/projects/harbor');
  expect(row('ses_plain').hasAttribute('data-compose-named')).toBe(false);
});

test.skipIf(!hasDom)("To's button names a picked session first, then its project; with no name, its agent first as before", () => {
  render(
    <>
      <span data-to="named">
        <ToSessionWords target={target('ses_a', 'claude-code', 'Berth scheduler fix')} name="Berth scheduler fix" machine={null} />
      </span>
      <span data-to="plain">
        <ToSessionWords target={target('ses_plain')} name={null} machine={null} />
      </span>
    </>,
  );
  const to = (which: string) => host!.querySelector(`[data-to="${which}"]`)!;
  expect(to('named').querySelector('b')?.textContent).toBe('Berth scheduler fix');
  expect(to('named').querySelector('[data-compose-detail]')?.textContent).toBe('· Claude Code in harbor');
  expect(to('plain').querySelector('b')?.textContent).toBe('Claude Code');
  expect(to('plain').querySelector('[data-compose-detail]')?.textContent).toBe('· harbor');
});

test.skipIf(!hasDom)("To says what it shows: a named session's spoken name leads with its name, a cloud agent's says what it is, one with none as before", async () => {
  const { composeToName } = await import('./toName');
  const said = (to: ComposeTarget, name: string | null, machine: string | null = null) => composeToName({ target: to, name, machine, start: null, ended: null, loading: false });
  expect(said(target('ses_a', 'claude-code', 'Berth scheduler fix'), 'Berth scheduler fix', 'Atlas')).toBe('To: Berth scheduler fix, Claude Code in harbor, on Atlas. Change');
  expect(said(target(CLOUD, 'cloud-grok', 'Grok Bot'), 'Grok Bot')).toBe('To: Grok Bot, cloud agent. Change');
  expect(said(target('ses_plain'), null)).toBe('To: Claude Code in harbor. Change');
});

test.skipIf(!hasDom)("a list with a session label and a long name keeps the names' grid: the name column as wide as its longest name, up to 60% of the list", () => {
  // The list's own one-line grid rules from inbox.css: the labels' rule comes later with the same weight, and once won.
  const css = readFileSync(join(import.meta.dir, '..', 'inbox.css'), 'utf8');
  sheet = document.createElement('style');
  sheet.textContent = css
    .split('\n')
    .filter((line) => /^\.ib-cp-list(\[data-session-(names|labels)\])+( \{|,$)/.test(line))
    .join('\n');
  document.head.appendChild(sheet);
  const long = 'Rework billing export so very large CSV files stream to disk in chunks ok';
  const projects: InboxComposeProject[] = [{ project: PROJECT, sessions: [live('ses_long', 'claude-code', long), live('ses_plain', 'codex')] }];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const list = host!.querySelector<HTMLElement>('[role="listbox"]')!;
  expect([list.hasAttribute('data-session-names'), list.hasAttribute('data-session-labels')]).toEqual([true, true]);
  // The owner's report (2026-12-08, "I can't see the full names"): a 28ch cap with a zero minimum, beside a folder
  // column that kept min(10ch, 24%), cut every name first. The names' column now grows to its longest name, up to 60%
  // of the list, so one very long name cannot push every row's agent, project and time out of a wide list. A plain
  // row's folder keeps a small floor (min(8ch, 18%)) so a long name never shrinks it to nothing.
  const columns = getComputedStyle(list).gridTemplateColumns.replace(/\s+/g, ' ');
  expect(columns).toStartWith('auto fit-content(60%) minmax(0, max-content) minmax(min(8ch, 18%), 1fr) ');
  // No cap on the names' column in `ch` (it was fit-content(28ch)).
  expect(columns.split(' ').slice(0, 2).join(' ')).not.toContain('ch');
});

test.skipIf(!hasDom)("a named row's name wins: its agent and project, then its time, share one cell after it; the agent gives way first and the time shows whole or not at all", () => {
  // The time (or a long Rex place, "· Rex · harbor / scheduler trial") had a column of its own, as wide as the longest:
  // it took the names' room. In one cell over the project, folder and time columns it sizes no column. A DOM without
  // layout checks the placement and the giving-way rules; tests/e2e/inbox-compose-to-several.spec.ts checks the widths.
  const css = readFileSync(join(import.meta.dir, '..', 'inbox.css'), 'utf8');
  sheet = document.createElement('style');
  sheet.textContent = css
    .split('\n')
    .filter((line) => /^\.ib-cp-(list(\[data-session-(names|labels)\])+|ok( > \.ib-cp-(om|os))?) \{/.test(line))
    .join('\n');
  document.head.appendChild(sheet);
  const projects: InboxComposeProject[] = [{ project: PROJECT, sessions: [live('ses_a', 'claude-code', 'Nightly sync retries'), live('ses_plain', 'codex')] }];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const row = (session: string) => host!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`)!;
  const place = (el: Element | null) => getComputedStyle(el!).gridColumn.replace(/\s+/g, ' ');
  const end = row('ses_a').querySelector('[data-compose-named-end]')!;
  expect(place(end)).toBe('3 / 6');
  // The name sits outside it, alone in its column.
  expect(end.querySelector('.ib-cp-oa')).toBeNull();
  const kind = end.querySelector<HTMLElement>('[data-compose-named-after]')!;
  const time = end.querySelector<HTMLElement>('.ib-cp-os')!;
  // The agent and project shrink first (to nothing), the time only once they are gone, and by wrapping out of sight.
  expect(Number(getComputedStyle(kind).flexShrink)).toBeGreaterThanOrEqual(1000000);
  expect(parseFloat(getComputedStyle(kind).minWidth)).toBe(0);
  expect(Number(getComputedStyle(time).flexShrink)).toBe(1);
  expect(getComputedStyle(time).flexWrap).toBe('wrap');
  expect(getComputedStyle(time).textOverflow).toBe('clip');
  // A row with no name keeps its project and its folder in their own columns.
  expect(place(row('ses_plain').querySelector('.ib-cp-op'))).toBe('');
});

test.skipIf(!hasDom)('two named rows that would read the same say the end of their folders; a row that reads apart is as it was; the time reads alike in named and plain rows', async () => {
  const { folderTails } = await import('./ToPicker');
  // "Now" is the moment the sessions started, so the time reads without a date on any day and in any time zone.
  setSystemTime(new Date(STARTED));
  const projects: InboxComposeProject[] = [
    {
      project: PROJECT,
      sessions: [
        live('ses_fix_a', 'claude-code', 'Berth scheduler fix', '/home/charlie/trees/fix-a/harbor'),
        live('ses_fix_b', 'claude-code', 'Berth scheduler fix', '/home/charlie/trees/fix-b/harbor'),
        live('ses_docs', 'claude-code', 'Docs sidebar'),
        live('ses_plain', 'codex'),
      ],
    },
  ];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const row = (session: string) => host!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`)!;
  const after = (session: string) => row(session).querySelector('[data-compose-named-after]')?.textContent;
  expect(after('ses_fix_a')).toBe('Claude Code · harbor · fix-a/harbor');
  expect(after('ses_fix_b')).toBe('Claude Code · harbor · fix-b/harbor');
  expect(after('ses_docs')).toBe('Claude Code · harbor');
  expect(row('ses_docs').querySelector('[data-compose-apart]')).toBeNull();
  // "· 9:40 AM" in both kinds of row, never "9:40 AM" in one and "· 9:40 AM" in the other.
  const time = (session: string) => row(session).querySelector('.ib-cp-os')?.textContent ?? '';
  expect(time('ses_docs')).toMatch(/^· \d/);
  expect(time('ses_docs')).toBe(time('ses_plain'));
  // As few folder names as tell them apart.
  expect([...folderTails(['/w/harbor', '/w/harbor-docs']).values()]).toEqual(['harbor', 'harbor-docs']);
  expect([...folderTails(['/a/one/harbor', '/a/two/harbor']).values()]).toEqual(['one/harbor', 'two/harbor']);
});

test.skipIf(!hasDom)("two named rows in two worktrees of one repository (one project root) say their worktree, and To says it too; the main checkout's row and rows that read apart are as they were", async () => {
  const { composeToName } = await import('./toName');
  const { apartTails } = await import('./sessionApart');
  const { composeTargets } = await import('./model');
  // As the sessions read sends them (inbox-compose.ts): the same root, `worktree` only in a linked worktree.
  const crane = (session: string, worktree?: string, host = 'claude-code') => ({ ...live(session, host, 'Crane telemetry'), ...(worktree ? { worktree } : {}) });
  const projects: InboxComposeProject[] = [{ project: PROJECT, sessions: [crane('ses_a', 'fix-a'), crane('ses_b', 'fix-b'), crane('ses_main'), crane('ses_codex', 'fix-c', 'codex'), { ...live('ses_docs', 'claude-code', 'Docs sidebar'), worktree: 'fix-d' }] }];
  render(<ToPicker groups={composeGroups(projects, null)} selected={null} home="/home/charlie" phone={false} onPick={() => {}} onClose={() => {}} />);
  const row = (session: string) => host!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`)!;
  const after = (session: string) => row(session).querySelector('[data-compose-named-after]')?.textContent;
  expect(after('ses_a')).toBe('Claude Code · harbor · fix-a');
  expect(after('ses_b')).toBe('Claude Code · harbor · fix-b');
  expect(row('ses_a').getAttribute('aria-label')).toStartWith('Crane telemetry, Claude Code in harbor, ~/projects/harbor, fix-a, started ');
  expect(row('ses_b').getAttribute('aria-label')).toStartWith('Crane telemetry, Claude Code in harbor, ~/projects/harbor, fix-b, started ');
  // The main checkout's twin has no worktree to say; another agent's and another name's rows read apart: unchanged.
  for (const [session, words] of [['ses_main', 'Claude Code · harbor'], ['ses_codex', 'Codex · harbor'], ['ses_docs', 'Claude Code · harbor']] as const) {
    expect(after(session)).toBe(words);
    expect(row(session).querySelector('[data-compose-apart]')).toBeNull();
    expect(row(session).getAttribute('aria-label')).toStartWith(`${session === 'ses_docs' ? 'Docs sidebar' : 'Crane telemetry'}, ${words.split(' · ')[0]} in harbor, ~/projects/harbor, started `);
  }
  // To, with one of the pair picked: its spoken name and its Tip say the worktree; the main checkout's say as before.
  const targets = composeTargets(projects);
  const tails = apartTails(targets, (t) => t.label ?? null);
  const said = (session: string) => composeToName({ target: targets.find((t) => t.session === session)!, name: 'Crane telemetry', apart: tails.get(session) ?? null, machine: null, start: null, ended: null, loading: false });
  expect(said('ses_a')).toBe('To: Crane telemetry, Claude Code in harbor, fix-a. Change');
  expect(said('ses_main')).toBe('To: Crane telemetry, Claude Code in harbor. Change');
  act(() => root!.render(<ToSessionWords target={targets[0]!} name="Crane telemetry" machine={null} apart={tails.get('ses_a')} />));
  expect(host!.querySelector('[data-compose-detail]')?.textContent).toBe('· Claude Code in harbor');
  const detail = host!.querySelector<HTMLElement>('[data-compose-detail]')!;
  // Base UI opens on pointer rest (ui's Tooltip.dom.test.tsx); its popup is portaled to the body.
  await act(async () => {
    detail.dispatchEvent(new MouseEvent('mouseenter'));
    detail.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 900)));
  expect(document.querySelector('[data-project-tip] .ib-tip-name')?.textContent).toBe('harbor · fix-a');
});
