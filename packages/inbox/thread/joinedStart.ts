/**
 * A reply's "Start a new one" session before it started (still starting, or its start failed): its joined tag still
 * holds the launch's placeholder, `launch:<id>` (the store moves it to the real session once it started,
 * `settleJoinedLaunchStarted`). Until then the reply claims nothing for it: no "You added" line above it
 * (threadMoves.ts), no "tagged" in its header and no delivery line under it (Thread.tsx), as New message's launch
 * draws no session before it started; its run line under the reply (JoinedRunLine.tsx) says Starting… or the failure.
 * Once it started, the three read as for any session the person added.
 */
import type { InboxMessageWire, InboxTag } from '@plannotator/core/inbox-types';
import { messageTags } from '../tags';

/** A joined tag whose session has not started (its launch's placeholder). */
export const unstartedJoin = (tag: Pick<InboxTag, 'joined' | 'session'>): boolean => tag.joined === true && tag.session.startsWith('launch:');

/** The person's message's tags as its header and delivery lines read them: without a session not started yet. */
export function startedTags(message: InboxMessageWire): InboxTag[] {
  return messageTags(message).filter((tag) => !unstartedJoin(tag));
}
