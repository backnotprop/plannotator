/**
 * Multiple Inboxes: the project menu's Mark all as read and Archive all, and their Undo (shared/inbox/project-batch.ts),
 * over every Inbox store. A project's threads can live in several stores (one folder is one project id across them), so
 * a batch runs in each store keeping the project, on the threads that store holds (`holds`: a thread caught mid-move is
 * taken once) and that are in the Inbox shown (none named: every Inbox's). An Undo writes each named thread in the store
 * holding it.
 *
 * With one Inbox (every person today, the switch off) each call is the first store's own, with the same arguments.
 */
import { InboxError } from "@plannotator/shared/inbox/schema";
import {
  archiveProject,
  markProjectRead,
  unarchiveProject,
  unmarkProjectRead,
  type ProjectArchiveBatch,
  type ProjectReadBatch,
  type ProjectUndoResult,
} from "@plannotator/shared/inbox/project-batch";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

/** The Inbox a batch is limited to (`"all"`: every one), and the server's rule for a thread's Inbox. */
export interface ProjectBatchInbox {
  inbox: string | "all";
  inboxOfThread: (threadId: string) => string;
}

/** Each store keeping project `projectId`, with the threads of it the batch takes there. */
function batchStores(stores: InboxRouter, projectId: string, scope: ProjectBatchInbox): { store: InboxStore; keep: (threadId: string) => boolean }[] {
  const parts = stores
    .everywhere("switcher")
    .filter((store) => store.project(projectId))
    .map((store) => ({ store, keep: (threadId: string) => stores.holds(store, threadId) && (scope.inbox === "all" || scope.inboxOfThread(threadId) === scope.inbox) }));
  if (parts.length === 0) throw new InboxError("project_not_found", `No project ${projectId}.`);
  return parts;
}

/** Mark all as read in every store keeping the project; a write that fails stops the rest, as in one store. */
export function markProjectReadEverywhere(stores: InboxRouter, projectId: string, scope: ProjectBatchInbox): ProjectReadBatch {
  if (stores.everywhere("switcher").length === 1) return markProjectRead(stores.first, projectId, scope.inbox);
  const out: ProjectReadBatch = { read: [], looked: [] };
  for (const { store, keep } of batchStores(stores, projectId, scope)) {
    const { error, read, looked } = markProjectRead(store, projectId, keep);
    out.read.push(...read);
    out.looked.push(...looked);
    if (error !== undefined) return { ...out, error };
  }
  return out;
}

/** Archive all in every store keeping the project; a write that fails stops the rest, as in one store. */
export function archiveProjectEverywhere(stores: InboxRouter, projectId: string, scope: ProjectBatchInbox): ProjectArchiveBatch {
  if (stores.everywhere("switcher").length === 1) return archiveProject(stores.first, projectId, scope.inbox);
  const out: ProjectArchiveBatch = { resolved: [], read: [] };
  for (const { store, keep } of batchStores(stores, projectId, scope)) {
    const { error, resolved, read } = archiveProject(store, projectId, keep);
    out.resolved.push(...resolved);
    out.read.push(...read);
    if (error !== undefined) return { ...out, error };
  }
  return out;
}

/**
 * An Undo's named threads, by the store holding each (the first for one no store holds). A store that does not keep
 * the project skips its threads, as one store skips a thread not of the project.
 */
function undoByStore<K extends string>(stores: InboxRouter, projectId: string, named: Record<K, readonly string[]>, run: (store: InboxStore, ids: Record<K, string[]>) => ProjectUndoResult): ProjectUndoResult {
  const keys = Object.keys(named) as K[];
  const byStore = new Map<InboxStore, Record<K, string[]>>();
  for (const key of keys)
    for (const id of named[key]) {
      const store = stores.forThread(id);
      let ids = byStore.get(store);
      if (!ids) byStore.set(store, (ids = Object.fromEntries(keys.map((k) => [k, [] as string[]])) as Record<K, string[]>));
      ids[key].push(id);
    }
  const out: ProjectUndoResult = { done: [], skipped: [] };
  if (!stores.everywhere("switcher").some((store) => store.project(projectId))) throw new InboxError("project_not_found", `No project ${projectId}.`);
  for (const [store, ids] of byStore) {
    if (!store.project(projectId)) {
      for (const key of keys) out.skipped.push(...ids[key]);
      continue;
    }
    const result = run(store, ids);
    out.done.push(...result.done);
    out.skipped.push(...result.skipped);
  }
  return out;
}

/** Undo of Mark all as read, each thread in the store holding it. */
export function unmarkProjectReadEverywhere(stores: InboxRouter, projectId: string, threadIds: readonly string[], looked: readonly string[]): ProjectUndoResult {
  if (stores.everywhere("switcher").length === 1) return unmarkProjectRead(stores.first, projectId, threadIds, looked);
  return undoByStore(stores, projectId, { read: threadIds, looked }, (store, ids) => unmarkProjectRead(store, projectId, ids.read, ids.looked));
}

/** Undo of Archive all, each thread in the store holding it. */
export function unarchiveProjectEverywhere(stores: InboxRouter, projectId: string, batch: { resolved: readonly string[]; read: readonly string[] }): ProjectUndoResult {
  if (stores.everywhere("switcher").length === 1) return unarchiveProject(stores.first, projectId, { resolved: [...batch.resolved], read: [...batch.read] });
  return undoByStore(stores, projectId, { resolved: batch.resolved, read: batch.read }, (store, ids) => unarchiveProject(store, projectId, ids));
}
