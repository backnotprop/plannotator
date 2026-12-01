/**
 * Multiple Inboxes: what the window's list (and its sections, counts, folders and the switcher's waits) reads over every
 * Inbox store. A thread moved into another Inbox lives in that Inbox's store, so a list read of one store would lose it.
 * Each reader takes every store's answer through the router's de-dup rule (`heldOnly`: a thread caught in two stores
 * mid-move is said once, by its holder); the list then scopes the rows to the Inbox shown (inbox-inboxes.ts `scope`,
 * by the store holding each thread).
 *
 * With one Inbox (every person today, the switch off) each reader is the first store's own call with the same
 * arguments, and returns that answer itself: no row, order, field or read changes (inbox-list-stores.test.ts).
 */
import type { InboxInitiative, InboxListRow, InboxPin, InboxProject, InboxSteps, InboxTagLook, InboxThreadPull } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";
import { tagsByName } from "./inbox-board-stores";
import { pinsInOrder } from "./inbox-pins-stores";
import { everyInboxRows } from "./inbox-window-route";

/** Every store the list reads (the switcher's counts need every Inbox), the first first. */
const listStores = (router: InboxRouter): readonly InboxStore[] => router.everywhere("switcher");

/** Of each store's `read`, the items of the threads it holds, the first store's first; one Inbox: its answer itself. */
function acrossStores<T>(router: InboxRouter, read: (store: InboxStore) => readonly T[], threadOf: (item: T) => string): readonly T[] {
  const all = listStores(router);
  if (all.length === 1) return read(all[0]!);
  return all.flatMap((store) => heldOnly(router, store, [...read(store)], threadOf));
}

/**
 * Every Inbox's list rows, newest activity first (the list's own order); one Inbox: `first.listRows()` (what
 * `rowsIn({ inbox: "all" })` returns: the same call, unfiltered).
 */
export function listRowsEverywhere(router: InboxRouter): InboxListRow[] {
  return everyInboxRows(router, "switcher");
}

/** Every Inbox's stars, in the person's order across Inboxes (inbox-pins-stores.ts); one Inbox: `first.pins()`. */
export function pinsEverywhere(router: InboxRouter): readonly InboxPin[] {
  return pinsInOrder(router);
}

/** Every Inbox's Priority adds; one Inbox: `first.priorities().threads`. */
export function priorityThreadsEverywhere(router: InboxRouter): readonly { thread_id: string; at: string }[] {
  return acrossStores(router, (store) => store.priorities().threads, (entry) => entry.thread_id);
}

/** Every Inbox's checklists; one Inbox: `first.allSteps()`. */
export function stepsEverywhere(router: InboxRouter): readonly InboxSteps[] {
  return acrossStores(router, (store) => store.allSteps(), (list) => list.thread_id);
}

/** Every Inbox's thread PR records; one Inbox: `first.allThreadPulls()`. */
export function threadPullsEverywhere(router: InboxRouter): InboxThreadPull[] {
  const all = listStores(router);
  if (all.length === 1) return all[0]!.allThreadPulls();
  return [...acrossStores(router, (store) => store.allThreadPulls(), (pull) => pull.thread_id)];
}

/** Each thread's live tags, read in the Inbox holding it (a tag is its Inbox's own); one Inbox: `first.allThreadTags()`. */
export function threadTagsEverywhere(router: InboxRouter): Map<string, string[]> {
  const all = listStores(router);
  if (all.length === 1) return all[0]!.allThreadTags();
  // Each tag as its shown tag (`tagsEverywhere`: one per name).
  const { idOf } = tagsByName(all);
  const out = new Map<string, string[]>();
  for (const store of all) for (const [threadId, tags] of store.allThreadTags()) if (router.holds(store, threadId)) out.set(threadId, [...new Set(tags.map(idOf))]);
  return out;
}

/**
 * Every Inbox's tags as the person sees them, the first's first: a live name is one tag across Inboxes (plan §2.3,
 * inbox-board-stores.ts `tagsByName`), with its look. One Inbox: `first.initiatives()`, each with its own look.
 */
export function tagsEverywhere(router: InboxRouter): { tag: InboxInitiative; store: InboxStore; look: InboxTagLook | undefined }[] {
  return tagsByName(listStores(router)).tags;
}

/**
 * The projects a person sees, over every Inbox (one folder is one project id on this computer): each by its first
 * Inbox to keep it, with that store (its combined projects are read there). One Inbox: `first.listProjects()`.
 */
export function projectsEverywhere(router: InboxRouter): { project: InboxProject; store: InboxStore }[] {
  const all = listStores(router);
  if (all.length === 1) return all[0]!.listProjects().map((project) => ({ project, store: all[0]! }));
  const seen = new Set<string>();
  const out: { project: InboxProject; store: InboxStore }[] = [];
  for (const store of all)
    for (const project of store.listProjects()) {
      if (seen.has(project.id)) continue;
      seen.add(project.id);
      out.push({ project, store });
    }
  return out;
}

/**
 * Every project folder on disk over every Inbox (combined ones included, as `allProjects`), each id once with the first
 * Inbox keeping it (its combined group is read there). One Inbox: `first.allProjects()`, in its order.
 */
export function allProjectsEverywhere(router: InboxRouter): { project: InboxProject; store: InboxStore }[] {
  const seen = new Set<string>();
  const out: { project: InboxProject; store: InboxStore }[] = [];
  for (const store of listStores(router))
    for (const project of store.allProjects()) {
      if (seen.has(project.id)) continue;
      seen.add(project.id);
      out.push({ project, store });
    }
  return out;
}

/** The project `id` from the first Inbox that keeps it (a project only another Inbox has is found there too). */
export function projectAnywhere(router: InboxRouter, id: string): InboxProject | null {
  for (const store of listStores(router)) {
    const project = store.project(id);
    if (project) return project;
  }
  return null;
}
