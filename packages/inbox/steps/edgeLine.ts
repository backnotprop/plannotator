/**
 * The checklist's edge line (the owner's pick "D · Edge line", R4, 2026-12-13): the thread foot's steps button as one
 * line of text at the row's right edge, "◉ Step 3 of 6 · Back off 2s, 8s… · 5 min". Only data the window already
 * has: the steps (status, `at`), the list's presence and `updated_at`, the waits-on-you rule, and when the session
 * last wrote in the thread. Pure: no DOM.
 */

import { inboxStepsProgress, type InboxStepsWire } from '@plannotator/core/inbox-types';
import { inboxAge } from '@plannotator/core/inbox-delivery-line';
import { whenTime } from '../format';
import { stepsAsOf, stepsListWaits, type StepsAnsweredSince } from './model';

/** The mark: the session's presence for the current step, the amber pause while it waits on the person, the check once all are done. */
export type EdgeMark = 'working' | 'idle' | 'ended' | 'waiting' | 'done';

export interface EdgeLine {
  mark: EdgeMark;
  /** "Step 3 of 6"; null once every step is done. */
  position: string | null;
  /** The current step's words, or "All 6 steps done". */
  words: string;
  /** "5 min", "quiet 2 hours", "as of 5:22 PM", "Waiting on you", the done time; null: nothing (under a minute on the step). */
  tail: string | null;
  /** What the step is, without the time: the live region speaks when it changes, and the words move once. */
  key: string;
  /** What the live region says when the step changes: "Step 3 of 6 in progress: …". */
  said: string;
  /** The time in the button's name, its units in words: "5 minutes on this step." */
  spokenTail: string;
  /** Its words change with the clock alone (the time on the step, "quiet 2 hours"): the line is drawn again each minute. */
  ticks?: boolean;
  /** The session is working on this very step (the filled dot): the step's name shimmers. Never while it waits, idles, ended or is done. */
  live?: boolean;
}

/** The shimmer band's half-width, after Motion Primitives' TextShimmer: 2 px for each character of the name. */
export const shimmerSpread = (words: string): string => `${words.length * 2}px`;


/**
 * The line for one list. The current step: the waiting one while the list waits on the person, else the one in
 * progress, else the first not done. Dropped steps are not counted, as in "3 of 6 steps done". `lastHeard`: when the
 * list's session last wrote in the thread, so "quiet" counts from the later of that and the list's last write.
 */
export function stepsEdgeLine(
  list: Pick<InboxStepsWire, 'id' | 'steps' | 'presence' | 'updated_at'>,
  options: { answeredSince?: StepsAnsweredSince; now?: Date; lastHeard?: string | null } = {},
): EdgeLine {
  const now = options.now ?? new Date();
  const counted = list.steps.filter((step) => step.status !== 'dropped');
  const { total } = inboxStepsProgress(list.steps);
  const waits = stepsListWaits(list, options.answeredSince);
  const current =
    (waits ? counted.find((step) => step.status === 'waiting') : undefined) ?? counted.find((step) => step.status === 'doing') ?? counted.find((step) => step.status !== 'done');
  if (!current) {
    const last = counted.map((step) => step.at).sort().at(-1);
    const words = total === 1 ? '1 step done' : `All ${total} steps done`;
    return { mark: 'done', position: null, words, tail: last ? whenTime(last, now) || null : null, key: `${list.id}:done`, said: `${words}.`, spokenTail: '' };
  }
  const position = `Step ${counted.indexOf(current) + 1} of ${total}`;
  const key = `${list.id}:${counted.indexOf(current)}:${current.status}:${current.step}`;
  if (waits && current.status === 'waiting') {
    return { mark: 'waiting', position, words: current.step, tail: 'Waiting on you', key, said: `${position} waits on you: ${current.step}.`, spokenTail: '' };
  }
  const said = `${position} ${current.status === 'doing' ? 'in progress' : 'is next'}: ${current.step}.`;
  const base = { position, words: current.step, key, said };
  if (list.presence === 'ended') {
    const asOf = stepsAsOf(list, now);
    return { ...base, mark: 'ended', tail: asOf ? `as of ${asOf}` : null, spokenTail: asOf ? `As of ${asOf}.` : '' };
  }
  if (list.presence === 'idle') {
    const since = [list.updated_at, options.lastHeard ?? ''].sort().at(-1)!;
    const quiet = inboxAge(since, now.getTime());
    return { ...base, mark: 'idle', tail: quiet ? `quiet ${quiet.long}` : 'quiet', spokenTail: quiet ? `Quiet ${quiet.spoken}.` : 'Quiet.', ticks: true };
  }
  const on = current.status === 'doing' ? inboxAge(current.at, now.getTime()) : null;
  const doing = current.status === 'doing';
  return { ...base, mark: 'working', tail: on?.long ?? null, spokenTail: on ? `${on.spoken} on this step.` : '', ticks: doing, live: doing };
}
