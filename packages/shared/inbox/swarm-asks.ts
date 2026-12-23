/**
 * When a swarm member is "waiting on you" (docs/agent-guides/inbox-swarm.md, the wire): only when it has something
 * open in the thread that the person must answer. An unread plain message never makes it waiting.
 */

import { inboxQuestionWaitsForList } from "@plannotator/core/inbox-questions";
import { inboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxStore } from "./store";

/**
 * How many of `session`'s questions, action items and permission prompts (`perm:<session>`) in the thread wait on the
 * person, by the list's rule (`inboxQuestionWaitsForList`: open, or a question picked and not sent; a message the
 * archive closed, an answered, superseded or set-aside one never counts).
 */
export function swarmOpenAsks(store: InboxStore, threadId: string, session: string): number {
  const permission = inboxPermissionSession(session);
  let asks = 0;
  for (const id of store.threadMessageIds(threadId)) {
    const author = store.message(id)?.author;
    if (author?.kind !== "agent" || (author.session !== session && author.session !== permission)) continue;
    if (store.alertHeld(id)) continue;
    for (const question of store.questionsOf(id)) if (inboxQuestionWaitsForList(question)) asks += 1;
  }
  return asks;
}
