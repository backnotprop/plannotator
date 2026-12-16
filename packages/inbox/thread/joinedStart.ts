/**
 * A reply's "Start a new one" session before it connected (still starting, or its start failed): its joined tag holds
 * the launch's placeholder, `launch:<id>`, until the start returned (the store moves it to the real session,
 * `settleJoinedLaunchStarted`), and the thread read's `joined_runs` says starting until that session connected
 * (tags.ts `joinNotConnected`). Until then the reply claims nothing for it: no "You added" line above it
 * (threadMoves.ts), no "tagged" in its header, no delivery line under it (Thread.tsx) and no session in the header's
 * count (tags.ts `threadParticipants`), as New message's launch draws no session before it started; its run line
 * under the reply (JoinedRunLine.tsx) says Starting… or the failure. Once it connected, they read as for any session
 * the person added.
 */
import type { InboxMessageWire, InboxTag, InboxThread } from '@plannotator/core/inbox-types';
import { joinNotConnected, messageTags } from '../tags';

/** A joined tag whose session has not connected yet (`joinNotConnected`). */
export const unstartedJoin = joinNotConnected;

/** The person's message's tags as its header and delivery lines read them: without a session not connected yet. */
export function startedTags(message: InboxMessageWire, thread: Pick<InboxThread, 'joined_runs'>): InboxTag[] {
  return messageTags(message).filter((tag) => !joinNotConnected(tag, message, thread));
}
