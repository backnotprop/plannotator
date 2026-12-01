/**
 * The projects a path names, never making one (an agent's list, search and card scope write nothing): moved out of
 * inbox.ts. Multiple Inboxes: every Inbox is asked, the first first, since a project has an instance of its own in
 * each Inbox it is in, and a project held only in another Inbox must still scope its agent's list. A folder is one
 * project id on this computer, so a folder two Inboxes keep is found once, as the first Inbox's instance; callers
 * scope by id, so the one entry reaches every Inbox's threads. With one Inbox the answer is the first store's, as before.
 */
import type { InboxProject } from "@plannotator/core/inbox-types";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

export interface InboxProjectRootResolved {
  root: string;
  folder: string;
  settled: boolean;
  worktree: string | null;
}

export function createInboxFindProjects(options: {
  stores: InboxRouter;
  resolve: (path: string) => Promise<InboxProjectRootResolved>;
  /** The nearest repository project holding `folder`, for a root git only guessed (inbox-project-root.ts). */
  holder: (folder: string) => InboxProject | null;
}) {
  /**
   * resolveProject's lookup without its creation, plus the project an Inbox from before worktrees folded kept for the
   * worktree itself; in each Inbox.
   */
  return async (path: string): Promise<{ projects: InboxProject[]; unresolved: boolean }> => {
    const { root, folder, settled, worktree } = await options.resolve(path);
    const projects: InboxProject[] = [];
    const add = (project: InboxProject | null) => {
      if (project && !projects.some((known) => known.id === project.id)) projects.push(project);
    };
    for (const store of options.stores.everywhere("agent")) {
      const existing = store.projectByRoot(root);
      if (existing) add(existing);
      else if (!settled && store === options.stores.first) add(options.holder(folder));
      add(worktree ? store.projectByRoot(worktree) : null);
    }
    return { projects, unresolved: !settled && projects.length === 0 };
  };
}
