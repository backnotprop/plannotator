/**
 * A linked computer's thread: its PRs, and their states, are the ones that computer stored. When it could not read a
 * PR (its state "unknown", or a problem with it), the thread's button shows the state this computer's own read of
 * the PR's card returned instead (the card the button opens already shows it), never one no read returned.
 *
 * What this computer read is kept per PR for the window's life, until a read of it fails: the card's read (`OnePull`)
 * and, for a thread with one such PR, the same cached card read when the thread opens and with each new answer for
 * it. A state the owning computer knows always wins.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { InboxThreadPullState, InboxThreadPullWire, InboxThreadPullsAnswer, InboxThreadPullsSummary } from '@plannotator/core/inbox-types';
import { parseForgeRefUrl, type ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import { loadRefCard } from '@plannotator/ui/utils/refCard';
import { machineOf } from '../inboxUrl';
import { pullHeadline } from './model';

const live = new Map<string, InboxThreadPullState>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

/**
 * A PR's card answered on this computer (`key`: the PR's key): its state is kept when the answer is one; a read that
 * failed drops the one kept, so an older state never stays shown as if it were read now.
 */
export function heardPullCard(key: string, result: ForgeRefCardResult | null | undefined): void {
  if (!result?.ok) {
    if (live.delete(key)) changed();
    return;
  }
  if (result.data.kind !== 'pull') return;
  const state = result.data.state;
  if (state !== 'open' && state !== 'draft' && state !== 'merged' && state !== 'closed') return;
  if (live.get(key) === state) return;
  live.set(key, state);
  changed();
}

/** Tests only: forget every state read here. */
export function resetLivePullStates(): void {
  live.clear();
  changed();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = () => version;

/** The owning computer could not read this PR. */
const unsure = (pull: Pick<InboxThreadPullWire, 'state' | 'problem'>) => pull.state === 'unknown' || !!pull.problem;

/**
 * The button's summary for `threadId`: as given, but on a linked computer's thread whose shown PR that computer could
 * not read, with the state this computer read for it, once a read here returned one.
 */
export function useShownWithLive(threadId: string, shown: InboxThreadPullsSummary | undefined, answer: InboxThreadPullsAnswer | null): InboxThreadPullsSummary | undefined {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  const far = machineOf(threadId) !== null;
  const one = far && answer?.pulls.length === 1 && unsure(answer.pulls[0]!) ? answer.pulls[0]! : null;
  // One such PR: its card, the same cached read its hover card makes, is read now rather than when the card opens,
  // and again with each new answer for the thread (the client cache keeps that to one request per PR per 30 s).
  useEffect(() => {
    if (!one) return;
    const target = parseForgeRefUrl(one.url);
    if (!target) return;
    void loadRefCard(one.url, target).then(
      (result) => heardPullCard(one.pull, result),
      () => undefined,
    );
    // Per answer: `one` comes from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [one?.url, answer]);
  if (!shown || !far) return shown;
  const key = shown.headline.key;
  const head = answer ? pullHeadline(answer) : null;
  const doubt = head ? head.pull === key && unsure(head) : shown.headline.state === 'unknown';
  const state = doubt ? live.get(key) : undefined;
  return state ? { ...shown, headline: { ...shown.headline, state } } : shown;
}
