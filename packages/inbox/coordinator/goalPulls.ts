/**
 * A goal's pull requests as its page draws them: the linked ones first, then those of the threads that work on this
 * goal alone (`goalOwnThreads`). Their state is on the threads' rows, a linked computer's too; the title and the
 * release are read once from the thread that has the pull request, on its own computer, and kept for this window.
 */
import { useEffect, useMemo, useState } from 'react';
import { forgePullUrl } from '@plannotator/core/forge-ref-card';
import { inboxThreadPullRefOfKey, inboxThreadPullText, type InboxListRow, type InboxThreadPullState, type InboxThreadPullWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { goalOwnThreads } from '../../shared/inbox/coordinator-goal-links';
import { inboxApi } from '../api';

export interface GoalPull {
  key: string;
  url: string;
  /** `#5306`, or `owner/repo#5306` while there is no title to say what it is. */
  label: string;
  title: string | null;
  /** Null when no thread here knows it: then no state is drawn. */
  state: Exclude<InboxThreadPullState, 'unknown'> | null;
  /** The release it is in, a tag (`v0.29.34`). Null when not known, or in none yet. */
  release: string | null;
}

type Told = Pick<InboxThreadPullWire, 'pull' | 'url' | 'label' | 'title' | 'release'>;
/** What each thread last answered, with the states it answered for. */
const read = new Map<string, { states: string; pulls: Told[] }>();
export const resetGoalPullsForTest = () => read.clear();

const itemsOf = (row: InboxListRow | undefined) => row?.pulls?.items ?? (row?.pulls ? [row.pulls.headline] : []);
const statesOf = (row: InboxListRow) => itemsOf(row).map((pull) => pull.key + pull.state).join();

/** Which pull requests, and the thread that has each on its list. */
export function goalPullsOn(goal: InboxCoordinatorAsk, goals: readonly InboxCoordinatorAsk[], rows: ReadonlyMap<string, InboxListRow>, held: readonly string[]) {
  const at = new Map<string, { row: InboxListRow; state: InboxThreadPullState }>();
  for (const id of new Set([...(goal.threads ?? []), ...held])) {
    const row = rows.get(id);
    for (const item of itemsOf(row)) if (!at.has(item.key)) at.set(item.key, { row: row!, state: item.state });
  }
  const linked = (goal.links ?? []).flatMap((link) => (link.kind === 'pull' ? [{ key: link.pull, url: link.url, name: link.name ?? null }] : []));
  const has = new Set(linked.map((pull) => pull.key));
  // A closed one nobody linked is an attempt that was dropped.
  const own = goalOwnThreads(goal, goals).flatMap((id) => itemsOf(rows.get(id))).filter((item) => item.state !== 'closed' && !has.has(item.key) && has.add(item.key));
  const given = own.flatMap((item) => {
    const ref = inboxThreadPullRefOfKey(item.key, '');
    return ref ? [{ key: item.key, url: ref.platform === 'github' && ref.host !== 'github.com' ? null : forgePullUrl(ref), name: null }] : [];
  });
  return [...linked, ...given].map((pull) => ({ ...pull, ...(at.get(pull.key) ?? { row: null, state: 'unknown' as const }) }));
}

export function useGoalPulls(goal: InboxCoordinatorAsk, goals: readonly InboxCoordinatorAsk[], rows: ReadonlyMap<string, InboxListRow>, held: readonly string[], active: boolean): GoalPull[] {
  const pulls = useMemo(() => goalPullsOn(goal, goals, rows, held), [goal, goals, rows, held]);
  const [, answered] = useState(0);
  const threads = new Map(pulls.flatMap(({ row }) => (row ? [[row.thread_id, statesOf(row)] as const] : [])));
  const wanted = [...threads].map(([id, states]) => `${id} ${states}`).join('\n');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    for (const [id, states] of threads) {
      if (read.get(id)?.states === states) continue;
      inboxApi.threadPulls(id, controller.signal, { releases: true }).then((answer) => {
        read.set(id, { states, pulls: answer.pulls });
        if (!controller.signal.aborted) answered((n) => n + 1);
      }, () => {});
    }
    return () => controller.abort();
  }, [wanted, active]); // eslint-disable-line react-hooks/exhaustive-deps
  return pulls.flatMap((pull) => {
    const told = pull.row ? read.get(pull.row.thread_id)?.pulls.find((one) => one.pull === pull.key) : undefined;
    const url = pull.url ?? told?.url;
    if (!url) return [];
    const title = pull.name ?? told?.title ?? null;
    const label = /[#!]\d+$/.exec(inboxThreadPullText({ pull: pull.key, url }))?.[0];
    return [{
      key: pull.key, url, title, label: title && label ? label : inboxThreadPullText({ pull: pull.key, url }),
      state: pull.state === 'unknown' ? null : pull.state,
      release: told?.release && told.release !== 'next' ? told.release : null,
    }];
  });
}

/** The release a finished goal went out with: the last of its pull requests'. Null while one of them is not in any. */
export function goalRelease(pulls: readonly GoalPull[]): { name: string; url: string } | null {
  const counted = pulls.filter((pull) => pull.state !== 'closed');
  if (!counted.length || counted.some((pull) => pull.state !== 'merged' || !pull.release)) return null;
  const last = counted.reduce((a, b) => (a.release!.localeCompare(b.release!, 'en', { numeric: true }) < 0 ? b : a));
  return { name: last.release!.replace(/^v/, ''), url: last.url.replace(/\/pull\/\d+.*$/, `/releases/tag/${last.release}`) };
}

/** The release in words, on a Review item. */
export function releaseWords(release: string | undefined, running: string | undefined) {
  if (!release) return 'Release unknown';
  if (release === 'next') return 'In the next release';
  const stable = /^v?\d+\.\d+\.\d+$/;
  if (!stable.test(release)) return 'Release unknown';
  if (!running || !stable.test(running)) return `Released in ${release}`;
  const current = running.replace(/^v/, '');
  const included = current.localeCompare(release.replace(/^v/, ''), 'en', { numeric: true }) >= 0;
  return `${release} · ${included ? 'Included in' : 'Missing from'} your v${current}`;
}
