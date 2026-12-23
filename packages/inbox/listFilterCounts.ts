/**
 * The filter menu's counts (components/ListFilter.tsx): how many threads each menu row would leave, that row's rule
 * with the other groups' picks (`countWhere`'s rule), for every row of the menu in one pass over the list's rows.
 *
 * Each row of the list is tested once per group that has picks (with `rowMatches`, so the rule is the filter's own):
 * kept by every group, it counts in every group's rows its own values match; left out by one group alone, it counts
 * only in that group's rows (a count leaves its own group's picks out); left out by two or more, nowhere. Before this
 * the menu walked every row once per menu row, about 28 times, on every draw, open or not.
 */
import type { InboxListRow } from '@plannotator/core/inbox-types';
import {
  NO_LIST_FILTER,
  PULL_OPTIONS,
  UPDATED_OPTIONS,
  rowAgentNames,
  rowMatches,
  rowNotSeen,
  rowPullMatches,
  updatedSpan,
  type ListFilter,
  type PullPick,
  type RowIsRoutine,
  type RowTagsOf,
  type UpdatedPick,
} from './listFilter';

type Group = 'projects' | 'updated' | 'agents' | 'pulls' | 'notSeen' | 'tags' | 'routines' | 'swarm';

export interface MenuCounts {
  notSeen: number;
  swarm: number;
  /** By preset ('today', '3d', '7d', '30d'), and 'range' for the custom range when one is picked. */
  updated: ReadonlyMap<string, number>;
  agents: ReadonlyMap<string, number>;
  routines: { routine: number; other: number };
  pulls: ReadonlyMap<PullPick, number>;
  tags: ReadonlyMap<string, number>;
  projects: ReadonlyMap<string, number>;
}

/** The filter holding only `group`'s picks: a row it leaves out is left out by that group. */
function only(filter: ListFilter, group: Group): ListFilter {
  return { ...NO_LIST_FILTER, [group]: filter[group] };
}

const bump = <K,>(map: Map<K, number>, key: K) => map.set(key, (map.get(key) ?? 0) + 1);

/**
 * Every count the menu draws, in one pass over `rows`. `custom`: the picked range (its row's count), or null. `tagsOf`
 * and `isRoutine` as `countWhere` takes them; with no `tagsOf` a row's own tags count.
 */
export function menuCounts(rows: readonly InboxListRow[], filter: ListFilter, now: number, custom: UpdatedPick | null, tagsOf?: RowTagsOf, isRoutine?: RowIsRoutine): MenuCounts {
  const picked: { group: Group; filter: ListFilter }[] = [];
  if (filter.projects.length > 0) picked.push({ group: 'projects', filter: only(filter, 'projects') });
  if (filter.updated) picked.push({ group: 'updated', filter: only(filter, 'updated') });
  if (filter.agents.length > 0) picked.push({ group: 'agents', filter: only(filter, 'agents') });
  if (filter.pulls.length > 0) picked.push({ group: 'pulls', filter: only(filter, 'pulls') });
  if (filter.notSeen) picked.push({ group: 'notSeen', filter: only(filter, 'notSeen') });
  if (filter.tags.length > 0) picked.push({ group: 'tags', filter: only(filter, 'tags') });
  if (filter.routines.length > 0) picked.push({ group: 'routines', filter: only(filter, 'routines') });
  if (filter.swarm) picked.push({ group: 'swarm', filter: only(filter, 'swarm') });

  const spans: [string, [number, number]][] = UPDATED_OPTIONS.map((o) => [o.value, updatedSpan(o.value, now)]);
  if (custom) spans.push(['range', updatedSpan(custom, now)]);

  let notSeen = 0;
  let swarm = 0;
  const updated = new Map<string, number>();
  const agents = new Map<string, number>();
  const routines = { routine: 0, other: 0 };
  const pulls = new Map<PullPick, number>();
  const tags = new Map<string, number>();
  const projects = new Map<string, number>();

  for (const row of rows) {
    // The one group that leaves this row out (null: none does); two or more: the row counts nowhere.
    let out: Group | null = null;
    let twice = false;
    for (const p of picked) {
      if (rowMatches(row, p.filter, now, undefined, tagsOf, isRoutine)) continue;
      if (out !== null) {
        twice = true;
        break;
      }
      out = p.group;
    }
    if (twice) continue;
    const counts = (group: Group) => out === null || out === group;

    if (counts('notSeen') && rowNotSeen(row)) notSeen += 1;
    if (counts('swarm') && row.swarm === true) swarm += 1;
    if (counts('updated')) {
      const at = Date.parse(row.last_at);
      for (const [key, [from, to]] of spans) if (at >= from && at < to) bump(updated, key);
    }
    if (counts('agents')) for (const name of rowAgentNames(row)) bump(agents, name);
    if (counts('routines')) routines[isRoutine?.(row) ? 'routine' : 'other'] += 1;
    if (counts('pulls')) for (const o of PULL_OPTIONS) if (rowPullMatches(row, o.value)) bump(pulls, o.value);
    if (counts('tags')) for (const id of new Set(tagsOf ? tagsOf(row) : (row.tags ?? []))) bump(tags, id);
    if (counts('projects')) bump(projects, row.project.id);
  }
  return { notSeen, swarm, updated, agents, routines, pulls, tags, projects };
}
