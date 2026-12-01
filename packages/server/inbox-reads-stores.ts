/**
 * Multiple Inboxes: the window's reads beside the list (the decisions list, Settings → Activity) over every Inbox
 * store, so a thread moved into another Inbox is still in them. The window does not say which Inbox it shows on these
 * reads (only the list read carries `?inbox=`), so each reads every Inbox, each thread from the store holding it.
 *
 * With one Inbox each reader is the first store's own call with the same arguments, and returns its answer itself
 * (inbox-reads-stores.test.ts).
 */
import type { InboxActivityModel, InboxDecision } from "@plannotator/core/inbox-types";
import { inboxActivity, type InboxActivitySource } from "@plannotator/shared/inbox/activity";
import { orderInboxDecisions } from "@plannotator/shared/inbox/decisions";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

/** Every Inbox's open decisions in the queue's one order; one Inbox: `first.openDecisions(filter)`. */
export function openDecisionsEverywhere(router: InboxRouter, filter: { projectId?: string | null }): InboxDecision[] {
  const all = router.everywhere("switcher");
  if (all.length === 1) return all[0]!.openDecisions(filter);
  // One clock: a message's seq orders it against every Inbox's, as inside one store.
  return orderInboxDecisions(all.flatMap((store) => store.openDecisions(filter).filter((decision) => router.holds(store, decision.thread.id)).map((decision) => ({ decision, seq: store.messageCursor(decision.message.id) ?? 0 }))));
}

/** The threads snoozed now in any Inbox; one Inbox: `first.snoozedThreads()`. */
export function snoozedEverywhere(router: InboxRouter): Set<string> {
  const all = router.everywhere("switcher");
  if (all.length === 1) return all[0]!.snoozedThreads();
  return new Set(all.flatMap((store) => [...store.snoozedThreads()].filter((threadId) => router.holds(store, threadId))));
}

/** Settings → Activity over every Inbox; one Inbox: `first.activity(span)`. */
export function activityEverywhere(router: InboxRouter, span: { fromMs: number; toMs: number; projectId: string | null }): InboxActivityModel {
  const all = router.everywhere("switcher");
  if (all.length === 1) return all[0]!.activity(span);
  function* sources(): Iterable<InboxActivitySource> {
    for (const store of all) for (const source of store.activitySources(span.fromMs)) if (router.holds(store, source.thread_id)) yield source;
  }
  const project = span.projectId;
  // A project's combined ones are read where it is kept (one folder is one project id on this computer).
  const inProject = project === null ? undefined : (projectId: string) => all.some((store) => store.project(projectId) !== null && store.sameProject(projectId, project));
  return inboxActivity(sources(), { ...span, inProject });
}
