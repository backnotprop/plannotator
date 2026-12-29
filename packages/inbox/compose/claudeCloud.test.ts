/**
 * "Claude Code (Cloud)" in New thread's To (claudeCloud.ts, toMachines.ts). What regresses: the row on a computer
 * that can't start one, or in a menu that starts none (a Board card, Add an agent); a row that can't start being
 * picked, or not saying why, or naming the wrong computer; "cloud" or "claude.ai" not finding it; a start sent with no
 * pairing, or through one no session ever used while a proven one is there; a setup left halfway read as done.
 */
import { expect, test } from 'bun:test';
import type { InboxCloudRepo, InboxComposeClaudeCloud, InboxComposeStartIn } from '@plannotator/core/inbox-types';
import { claudeCloudOn, claudeCloudStart } from './claudeCloud';
import { cloudAt, cloudBranches, cloudNote, startWhere } from './cloudRepos';
import { SCRATCH_PICK, type ComposeStart } from './model';
import { HERE, pickable, toItemOn, toItems, toStartAgent, toStartKey, type ToItem, type ToMachine } from './toMachines';

const A = { session: 'cloud.aaaaaaaaaaaa', name: 'Claude Code (Cloud)', connected: false };
const B = { session: 'cloud.bbbbbbbbbbbb', name: 'Work', connected: true };
const ATLAS = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const REPOS: InboxCloudRepo[] = [
  { repo: 'acme/harbor', github: true, checkouts: [{ project_id: 'prj_h', branch: 'main' }, { project_id: 'prj_h', folder: '/Users/me/trees/tide', branch: 'fix/tide-table' }] },
  { repo: 'acme/ferry', github: true, checkouts: [{ project_id: 'prj_f', branch: 'develop' }] },
];
const block = (cloud?: Partial<InboxComposeClaudeCloud>): InboxComposeStartIn => ({
  default: 'inbox',
  places: [],
  ...(cloud ? { claude_cloud: { agents: ['claude-code'], ready: true, pairings: [], ...cloud } } : {}),
});
const on = (cloud: Partial<InboxComposeClaudeCloud> | undefined, over: Partial<Parameters<typeof claudeCloudOn>[1]> = {}) => {
  const there = claudeCloudOn(block(cloud), { phone: false, made: null, machineName: null, ...over });
  return there && { ...there, repos: REPOS };
};
const project = (id: string, name: string) => ({ id, name, root: `/Users/me/${name}`, exists: true });
const computer = (over: Partial<ToMachine> = {}): ToMachine => ({
  key: HERE,
  machine: null,
  name: 'Lumen',
  self: true,
  asleep: false,
  since: null,
  home: '/Users/me',
  groups: [],
  launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }], projects: [project('prj_h', 'harbor'), project('prj_f', 'ferry')] },
  notice: null,
  ...over,
});
type Start = Extract<ToItem, { type: 'start' }>;
const starts = (machines: ToMachine[], query = '', chosen = HERE) => toItems({ machines, chosen, query, current: null }).filter((item): item is Start => item.type === 'start');
const names = (items: Start[]) => items.map((item) => `${item.start.name} in ${startWhere(item.start)}`);

test('its own row after Claude Code, only on a computer that can start one and only where the menu offers it', () => {
  const atlas = computer({ key: ATLAS, machine: ATLAS, name: 'Atlas', self: false });
  const here = computer({ cloud: on({ pairings: [B] }) });
  expect(names(starts([here, atlas]))).toEqual(['Claude Code in harbor', 'Claude Code (Cloud) in acme/harbor · main', 'Codex in harbor']);
  expect(names(starts([here, atlas], '', ATLAS))).toEqual(['Claude Code in harbor', 'Codex in harbor']);
  expect(on(undefined)).toBeNull();
});

test('typing "cloud" or "claude.ai" finds it, and a project offers it beside Claude Code', () => {
  const here = [computer({ cloud: on({ pairings: [B] }) })];
  for (const query of ['cloud', 'claude.ai', 'Claude Code (Cloud)']) expect(names(starts(here, query))).toEqual(['Claude Code (Cloud) in acme/harbor · main']);
  expect(names(starts(here, 'ferry'))).toEqual(['Claude Code in ferry', 'Claude Code (Cloud) in acme/ferry · develop', 'Codex in ferry']);
  expect(names(starts(here, 'ferry cloud'))).toEqual(['Claude Code (Cloud) in acme/ferry · develop']);
});

test("where it can't start, the row says why in that computer's name, and is not one the keys pick", () => {
  const row = (cloud: Partial<InboxComposeClaudeCloud>, at = {}, over: Partial<ToMachine> = {}) => starts([computer({ cloud: on(cloud, at), ...over })]).find((item) => item.start.cloud)!;
  const gone = { ready: false, blocked: 'Claude Code isn’t on this computer’s PATH.' };
  expect(row(gone).off).toBe('Claude Code isn’t on this computer’s PATH');
  expect(row(gone, { machineName: 'Studio' }).off).toBe('Claude Code isn’t on Studio’s PATH');
  expect(row({}, { phone: true }).off).toBe('Set it up on a computer first');
  const scratch = { launch: { agents: [{ agent: 'claude-code' as const, name: 'Claude Code' }], projects: [{ ...project(SCRATCH_PICK, 'New scratch folder') }] } };
  // A new scratch folder is no repository: the row starts in the computer's first one, and says so.
  expect(startWhere(row({ pairings: [B] }, {}, { launch: { ...scratch.launch, projects: [...scratch.launch.projects, project('prj_f', 'ferry')] } }).start)).toBe('acme/harbor · main');
  expect(starts([computer({ cloud: { ...on({ pairings: [B] })!, repos: [] }, ...scratch })])[1]!.off).toBe('Needs a git repository');
  expect(pickable(row(gone))).toBe(false);
  // Not set up is no reason: a computer's press opens the setup.
  expect(pickable(row({}))).toBe(true);
  expect(row({ pairings: [B] }, { phone: true }).off).toBeUndefined();
});

test('the check is on the row To names: Claude Code and Claude Code (Cloud) are never both on', () => {
  const rows = starts([computer({ cloud: on({ pairings: [A, B] }) })]);
  expect(rows.slice(0, 3).map((row) => row.start.name)).toEqual(['Claude Code', 'Claude Code (Cloud)', 'Claude Code (Cloud) · Work']);
  for (const picked of rows) {
    const selected = toStartKey(null, toStartAgent(picked.start), 'prj_f');
    expect(rows.filter((row) => toItemOn(row, selected, false))).toEqual([picked]);
  }
});

test('the pairing a start goes through: the pick while it is there, else a proven one, else the one just made; one left before Done is none', () => {
  const start: ComposeStart = { agent: 'claude-code', name: 'Claude Code', project: project('prj_h', 'harbor') };
  const through = (pick: Parameters<typeof claudeCloudStart>[1], there: ReturnType<typeof on>) => ({ pairing: claudeCloudStart(start, pick, there).cloud!.pairing });
  expect(through({ pairing: null }, on({ pairings: [A, B] }))).toEqual({ pairing: B.session });
  expect(through({ pairing: A.session }, on({ pairings: [A, B] }))).toEqual({ pairing: A.session });
  expect(through({ pairing: 'cloud.cccccccccccc' }, on({ pairings: [A, B] }))).toEqual({ pairing: B.session });
  expect(through({ pairing: null }, on({}, { made: A }))).toEqual({ pairing: A.session });
  expect(through({ pairing: null }, on({ pairings: [A] }, { unfinished: [A.session] }))).toEqual({ pairing: null });
  expect(through({ pairing: null }, on({ pairings: [{ ...A, connected: true }] }, { unfinished: [A.session] }))).toEqual({ pairing: A.session });
});

test('the agent started last gives way to Claude Code where the cloud can’t start now; a pick never does', () => {
  const start: ComposeStart = { agent: 'claude-code', name: 'Claude Code', project: project('prj_h', 'harbor') };
  const last = { pairing: null, last: true as const };
  expect(claudeCloudStart(start, last, on({ pairings: [B] })).name).toBe('Claude Code (Cloud)');
  for (const there of [null, on({}), on({ pairings: [B], ready: false })]) expect(claudeCloudStart(start, last, there)).toBe(start);
  expect(claudeCloudStart(start, { pairing: B.session }, on({ pairings: [B], ready: false })).cloud).toMatchObject({ pairing: B.session });
});

test('the worktree picked for its branch is the one named and sent; one that is gone falls back to the project itself, by name', () => {
  const start: ComposeStart = { agent: 'claude-code', name: 'Claude Code', project: project('prj_h', 'harbor') };
  const there = on({ pairings: [B] });
  const at = (checkout?: string) => claudeCloudStart(start, { pairing: null, ...(checkout ? { checkout } : {}) }, there);
  expect([startWhere(at('/Users/me/trees/tide')), at('/Users/me/trees/tide').cloud!.checkout]).toEqual(['acme/harbor · fix/tide-table', '/Users/me/trees/tide']);
  expect([startWhere(at('/Users/me/trees/gone')), at('/Users/me/trees/gone').cloud!.checkout]).toEqual(['acme/harbor · main', undefined]);
  expect(cloudBranches({ ...REPOS[0]!, checkouts: [...REPOS[0]!.checkouts, { project_id: 'prj_2', branch: 'main' }] })).toEqual(REPOS[0]!.checkouts);
});

test('a copy is said before the Send, and so are commits GitHub does not have', () => {
  const at = cloudAt(REPOS, 'prj_h')!;
  expect(cloudNote(at, 0, 'this computer')).toBeNull();
  expect(cloudNote(at, null, 'this computer')).toBeNull();
  expect(cloudNote(at, 3, 'Studio')).toContain('3 commits on Studio');
  expect(cloudNote({ ...at, repo: { ...at.repo, github: false, uploads: true } }, 3, 'this computer')).toStartWith('Not on GitHub');
});
