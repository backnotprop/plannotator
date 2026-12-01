/**
 * Multiple Inboxes: the person's writes on a whole project, over every Inbox store. One folder is one project id across
 * the Inboxes that keep it (inbox-list-stores.ts `projectsEverywhere`), and the window shows it as one project, so the
 * project menu's Rename… and Reset name, and Settings → Storage's Delete, change every Inbox's copy of it.
 *
 * With one Inbox (every person today, the switch off) each is the first store's own call, with the same arguments.
 */
import type { InboxProject } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

/** The stores keeping project `projectId`, the first first; none: the first alone (its refusal is the first's, as before). */
function keepers(stores: InboxRouter, projectId: string): readonly InboxStore[] {
  const all = stores.everywhere("switcher");
  if (all.length === 1) return all;
  const keeping = all.filter((store) => store.project(projectId));
  return keeping.length > 0 ? keeping : [stores.first];
}

/** Rename… (a name) or Reset name (null) on every Inbox's copy; a refused name is refused before any is written. */
export function renameProjectEverywhere(stores: InboxRouter, projectId: string, name: string | null): InboxProject {
  const [first, ...rest] = keepers(stores, projectId);
  const renamed = first!.renameProject(projectId, name);
  for (const store of rest) store.renameProject(projectId, name);
  return renamed;
}

/** Storage's Delete: the project's folder and its files in every Inbox that keeps it. */
export function deleteProjectEverywhere(stores: InboxRouter, projectId: string): void {
  for (const store of keepers(stores, projectId)) store.deleteProject(projectId);
}
