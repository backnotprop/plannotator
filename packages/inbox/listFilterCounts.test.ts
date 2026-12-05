/**
 * The filter menu's counts in one pass (listFilterCounts.ts) against the rule they replace: for every menu row, the
 * count is `countWhere` with that row's own test, the way ListFilter.tsx counted each row before.
 *
 * What this catches: a row counted where another group's pick leaves it out, a row left out of its own group's count
 * by that group's picks (a count leaves its own group out), a row counted twice for one tag or agent, a custom range
 * counted from the wrong days, a Routine or Pull request row counted by the wrong test.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { NO_LIST_FILTER, PULL_OPTIONS, UPDATED_OPTIONS, countWhere, rowAgentNames, rowNotSeen, rowPullMatches, updatedSpan, type ListFilter, type UpdatedPick } from './listFilter';
import { menuCounts } from './listFilterCounts';

const NOW = new Date(2026, 10, 20, 15, 0, 0).getTime();
const HOSTS = ['claude-code', 'codex', 'pi', 'opencode'];
const PROJECTS = ['prj_a', 'prj_b', 'prj_c'];
const TAGS = ['tag_1', 'tag_2', 'tag_3'];
const STATES = ['open', 'draft', 'merged', 'closed', 'unknown'] as const;

/** A fixed spread of rows: every project, agent, age, PR state and tag mix, some read. */
function rows(): InboxListRow[] {
  const out: InboxListRow[] = [];
  for (let i = 0; i < 160; i++) {
    const host = HOSTS[i % HOSTS.length]!;
    const two = i % 7 === 0;
    const pull = i % 5 === 0 ? undefined : { count: 1, headline: { key: `github.com/o/r#${i}`, state: STATES[i % STATES.length]! } };
    out.push({
      thread_id: `t${i}`,
      project: { id: PROJECTS[i % PROJECTS.length]!, name: PROJECTS[i % PROJECTS.length]! },
      subject: `Thread ${i}`,
      author: { kind: 'agent', host, session: `s${i}`, name: null },
      participants: two ? [{ host }, { host: HOSTS[(i + 1) % HOSTS.length]! }, { host }] : undefined,
      last_at: new Date(NOW - (i % 41) * 19 * 3_600_000).toISOString(),
      unread: i % 3 !== 0,
      section: 'new',
      tags: i % 4 === 0 ? [TAGS[i % 3]!, TAGS[i % 3]!] : i % 6 === 0 ? [TAGS[0]!, TAGS[2]!] : [],
      pulls: pull,
    } as unknown as InboxListRow);
  }
  return out;
}

const FILTERS: { name: string; filter: ListFilter }[] = [
  { name: 'nothing', filter: NO_LIST_FILTER },
  { name: 'Not seen', filter: { ...NO_LIST_FILTER, notSeen: true } },
  { name: 'a project', filter: { ...NO_LIST_FILTER, projects: ['prj_b'] } },
  { name: 'last 3 days and an agent', filter: { ...NO_LIST_FILTER, updated: '3d', agents: ['Codex'] } },
  { name: 'a range, two tags, Not seen', filter: { ...NO_LIST_FILTER, updated: { from: '2026-11-10', to: '2026-11-17' }, tags: ['tag_1', 'tag_3'], notSeen: true } },
  { name: 'PRs, routines and a project', filter: { ...NO_LIST_FILTER, pulls: ['open', 'none'], routines: ['routine'], projects: ['prj_a', 'prj_c'] } },
  { name: 'every group', filter: { projects: ['prj_a'], updated: '30d', agents: ['Claude Code', 'Pi'], pulls: ['any'], notSeen: true, tags: ['tag_2'], routines: ['other'] } },
];

const isRoutine = (row: InboxListRow) => Number(row.thread_id.slice(1)) % 9 === 0;
const ownTags = (row: InboxListRow) => row.tags ?? [];

describe('the filter menu counts every row in one pass, as each row counted before', () => {
  for (const { name, filter } of FILTERS) {
    for (const tagsOf of [undefined, ownTags]) {
      test(`${name}${tagsOf ? ', tags read by the window' : ''}`, () => {
        const list = rows();
        const custom: UpdatedPick | null = filter.updated && typeof filter.updated !== 'string' ? filter.updated : null;
        const counts = menuCounts(list, filter, NOW, custom, tagsOf, isRoutine);
        const before = (group: Parameters<typeof countWhere>[3], t: (row: InboxListRow) => boolean) => countWhere(list, filter, NOW, group, t, tagsOf, isRoutine);
        const inSpan = (pick: UpdatedPick) => {
          const [from, to] = updatedSpan(pick, NOW);
          return (row: InboxListRow) => Date.parse(row.last_at) >= from && Date.parse(row.last_at) < to;
        };
        expect(counts.notSeen).toBe(before('notSeen', rowNotSeen));
        for (const o of UPDATED_OPTIONS) expect(counts.updated.get(o.value) ?? 0).toBe(before('updated', inSpan(o.value)));
        if (custom) expect(counts.updated.get('range') ?? 0).toBe(before('updated', inSpan(custom)));
        for (const agent of ['Claude Code', 'Codex', 'Pi', 'OpenCode']) expect(counts.agents.get(agent) ?? 0).toBe(before('agents', (row) => rowAgentNames(row).includes(agent)));
        for (const value of ['routine', 'other'] as const) expect(counts.routines[value]).toBe(before('routines', (row) => isRoutine(row) === (value === 'routine')));
        for (const o of PULL_OPTIONS) expect(counts.pulls.get(o.value) ?? 0).toBe(before('pulls', (row) => rowPullMatches(row, o.value)));
        for (const tag of TAGS) expect(counts.tags.get(tag) ?? 0).toBe(before('tags', (row) => (tagsOf ? tagsOf(row) : (row.tags ?? [])).includes(tag)));
        for (const project of PROJECTS) expect(counts.projects.get(project) ?? 0).toBe(before('projects', (row) => row.project.id === project));
      });
    }
  }

  test('the spread reaches every case: some counts are cut by another group, none is zero everywhere', () => {
    const counts = menuCounts(rows(), NO_LIST_FILTER, NOW, null);
    expect(counts.notSeen).toBeGreaterThan(0);
    expect([...counts.agents.keys()].sort()).toEqual(['Claude Code', 'Codex', 'OpenCode', 'Pi']);
    expect(counts.pulls.get('none')).toBeGreaterThan(0);
    expect(counts.tags.get('tag_2')).toBeGreaterThan(0);
  });
});
