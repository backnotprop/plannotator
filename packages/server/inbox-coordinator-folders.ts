/**
 * The folders a coordinator's agent opens after its projects changed (docs/agent-guides/inbox-coordinator.md, "Several
 * projects"). Nothing wider than was picked ever opens: a project ticked now opens by the folder picked of it (a
 * worktree, a subfolder), else by the one the chat itself started in, else by its root; one ticked before keeps the folders it had, so a picked folder that is
 * gone closes instead of turning into its whole repository. One git could not place in time stays open while a project
 * ticked before has no other folder open (likely its own). Pure.
 */
export function coordinatorFolders(input: {
  /** The projects ticked now, and before this change (none when the launch never had any folders of its own). */
  ids: readonly string[];
  before: readonly string[];
  /** The folders open now and the one just added, each with the projects it belongs to (none: gone); `unknown`: git did not answer. */
  picked: readonly { folder: string; projects: readonly string[]; unknown?: boolean }[];
  /** The folder the chat's first agent was started in, and its project: how that project was picked. Absent: not started here, or gone. */
  home?: { folder: string; project: string } | null;
  rootOf: (id: string) => string | null;
}): string[] {
  const folders = input.ids.flatMap((id) => {
    const its = input.picked.filter((one) => one.projects.includes(id)).map((one) => one.folder);
    const root = its.length > 0 || input.before.includes(id) ? null : input.home?.project === id ? input.home.folder : input.rootOf(id);
    return root ? [root] : its;
  });
  const missing = input.ids.some((id) => input.before.includes(id) && !input.picked.some((one) => one.projects.includes(id)));
  const unknown = missing ? input.picked.filter((one) => one.unknown).map((one) => one.folder) : [];
  return [...new Set([...folders, ...unknown])];
}
