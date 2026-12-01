/**
 * Small by-id reads and one write of inbox.ts's, with multiple Inboxes (shared/inbox/stores.ts): `plannotator inbox
 * --open <id>`'s thread, the Reviews page's owner row of a PR, and an agent's capability note in its own thread, each
 * in the Inbox holding the thread. A capability note with no thread starts one in the first Inbox (where a new thread
 * goes is step 5). With one Inbox every call is the first store's own call, in the same order.
 */

import type { InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import type { InboxCapabilityContext } from "./inbox-capability-agent";

/** The thread a ref names (a thread id, or any message's id: its thread), when an Inbox holds it; else null. */
export function threadOfRef(stores: InboxRouter, ref: string): string | null {
  const own = stores.forMessage(ref);
  const threadId = own.message(ref)?.thread_id ?? null;
  return threadId && own.thread(threadId) ? threadId : null;
}

/** A thread's list row, read in the Inbox holding it. */
export function listRowWhereHeld(stores: InboxRouter, threadId: string): InboxListRow | null {
  return stores.forThread(threadId).listRow(threadId);
}

/**
 * The capability turn's one line for the person (`InboxCapabilityContext.tell`): in that thread, in the Inbox holding
 * it; else a new thread in the agent's project, in the first Inbox.
 */
export function createCapabilityTell(stores: InboxRouter): InboxCapabilityContext["tell"] {
  return async (by, threadId, project, body) => {
    const author = { kind: "agent" as const, host: by.host, session: by.session, name: by.name };
    const own = threadId ? stores.forMessage(threadId) : stores.first;
    const thread = threadId ? own.message(threadId) : null;
    // The Inbox's own kind of note: no sound (`launch_note`).
    if (thread) return own.sendMessage({ author, body, launch_note: true, project_id: thread.project_id, reply_to: own.threadMessageIds(thread.thread_id).at(-1) ?? thread.thread_id }).message.thread_id;
    const projectId = await project();
    const store = stores.first;
    return projectId && store.project(projectId) ? store.sendMessage({ author, body, launch_note: true, project_id: projectId, subject: body }).message.thread_id : null;
  };
}
