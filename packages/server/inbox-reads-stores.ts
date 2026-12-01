/**
 * Multiple Inboxes: the window's reads beside the list (the decisions list, Settings → Activity) over every Inbox
 * store, each thread from the store holding it, so a thread moved into another Inbox is still in them. The window's
 * read names the Inbox it shows (`?inbox=`, as the list's): `shown` keeps that Inbox's threads (inbox-inboxes.ts
 * `inShown`, the list's own rule). None named (the phone, a linked computer, the feature off): every Inbox's.
 *
 * With one Inbox and none named each reader is the first store's own call with the same arguments, and returns its
 * answer itself (inbox-reads-stores.test.ts).
 */
import type { InboxSnooze } from "@plannotator/core/inbox-snooze";
import type { InboxActivityModel, InboxDecision, InboxListRow } from "@plannotator/core/inbox-types";
import { inboxActivity, type InboxActivitySource } from "@plannotator/shared/inbox/activity";
import { orderInboxDecisions } from "@plannotator/shared/inbox/decisions";
import { inboxArchivedRows } from "@plannotator/shared/inbox/list";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";
import { listRowsEverywhere } from "./inbox-list-stores";

/** Whether a thread is in the Inbox the window shows; null: none named (every Inbox). */
export type InboxShownThreads = ((threadId: string) => boolean) | null;

/** The Archived pane's threads, newest archived first (`shown`: the Inbox's own); one Inbox and none named: the first's. */
export function archivedRowsEverywhere(router: InboxRouter, shown: InboxShownThreads = null): InboxListRow[] {
  const archived = inboxArchivedRows(listRowsEverywhere(router));
  return shown ? archived.filter((row) => shown(row.thread_id)) : archived;
}

/** Every Inbox's open decisions in the queue's one order (`shown`: the Inbox's own); one Inbox: `first.openDecisions(filter)`. */
export function openDecisionsEverywhere(router: InboxRouter, filter: { projectId?: string | null }, shown: InboxShownThreads = null): InboxDecision[] {
  const all = router.everywhere("switcher");
  if (all.length === 1) return shown ? all[0]!.openDecisions(filter).filter((decision) => shown(decision.thread.id)) : all[0]!.openDecisions(filter);
  // One clock: a message's seq orders it against every Inbox's, as inside one store.
  return orderInboxDecisions(all.flatMap((store) => store.openDecisions(filter).filter((decision) => router.holds(store, decision.thread.id) && (!shown || shown(decision.thread.id))).map((decision) => ({ decision, seq: store.messageCursor(decision.message.id) ?? 0 }))));
}

/** The threads snoozed now in any Inbox; one Inbox: `first.snoozedThreads()`. */
export function snoozedEverywhere(router: InboxRouter): Set<string> {
  const all = router.everywhere("switcher");
  if (all.length === 1) return all[0]!.snoozedThreads();
  return new Set(all.flatMap((store) => [...store.snoozedThreads()].filter((threadId) => router.holds(store, threadId))));
}

/** Every Inbox's snoozes by thread (a row of any Inbox reads its own); mid-move a thread's is its holder's. */
export function snoozesEverywhere(router: InboxRouter): Map<string, InboxSnooze> {
  return new Map(router.everywhere("badge").flatMap((one) => heldOnly(router, one, [...one.snoozes()], (snooze) => snooze.thread_id)).map((snooze) => [snooze.thread_id, snooze]));
}

/** Settings → Activity over every Inbox (`shown`: the Inbox's own threads); one Inbox and none named: `first.activity(span)`. */
export function activityEverywhere(router: InboxRouter, span: { fromMs: number; toMs: number; projectId: string | null }, shown: InboxShownThreads = null): InboxActivityModel {
  const all = router.everywhere("switcher");
  if (all.length === 1 && !shown) return all[0]!.activity(span);
  function* sources(): Iterable<InboxActivitySource> {
    for (const store of all) for (const source of store.activitySources(span.fromMs)) if (router.holds(store, source.thread_id) && (!shown || shown(source.thread_id))) yield source;
  }
  const project = span.projectId;
  // A project's combined ones are read where it is kept (one folder is one project id on this computer).
  const inProject = project === null ? undefined : (projectId: string) => all.some((store) => store.project(projectId) !== null && store.sameProject(projectId, project));
  return inboxActivity(sources(), { ...span, inProject });
}
