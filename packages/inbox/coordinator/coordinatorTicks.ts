/**
 * The projects ticked for a coordinator (docs/agent-guides/inbox-coordinator.md), in New coordinator's folder menu and
 * on its setup page: the one it sits in (`start`), the others whose files it opens too (`also`), and whether it looks
 * after every project. Pure, so both places tick the same way.
 */
import { folderProject, SCRATCH_PICK, type LaunchProject } from '../compose/model';

/** One is always ticked: a coordinator sits somewhere. */
export interface CoordinatorTicks {
  start: LaunchProject;
  also: readonly LaunchProject[];
}

/** A scratch folder with nothing ticked beside it is only where To starts by default: the first project picked takes its place. */
const onlyScratch = ({ start, also }: CoordinatorTicks) => start.id === SCRATCH_PICK && also.length === 0;

/** A press on a project: ticked or unticked. Unticking the one it sits in moves it to the next; the last one stays. */
export function toggleTick({ start, also }: CoordinatorTicks, project: LaunchProject): CoordinatorTicks {
  if (project.id === start.id) return also.length > 0 ? { start: also[0]!, also: also.slice(1) } : { start, also };
  if (onlyScratch({ start, also })) return { start: project, also };
  return also.some((p) => p.id === project.id) ? { start, also: also.filter((p) => p.id !== project.id) } : { start, also: [...also, project] };
}

/** "Add a folder…": ticked, and left ticked when it was already. */
export function addTick(ticks: CoordinatorTicks, project: LaunchProject): CoordinatorTicks {
  if (onlyScratch(ticks)) return { start: project, also: [] };
  return project.id === ticks.start.id || ticks.also.some((p) => p.id === project.id) ? ticks : { ...ticks, also: [...ticks.also, project] };
}

/** The folder a project added by "Add a folder…" stands for; null for one of the Inbox's own. */
export const folderOfTick = (project: LaunchProject): string | null => (project.id === folderProject(project.root, project.name).id ? project.root : null);

/** The rows: the Inbox's projects, then the folders added here that are not projects yet. */
export function tickRows(projects: readonly LaunchProject[], ticked: readonly LaunchProject[]): LaunchProject[] {
  return [...projects, ...ticked.filter((p) => folderOfTick(p) !== null && !projects.some((q) => q.id === p.id))];
}

/** "harbor", "harbor, ledger", "harbor, ledger +1". */
export function ticksLabel(names: readonly string[]): string {
  return `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`;
}

/** `to.launch.also`. */
export const alsoOfTicks = (also: readonly LaunchProject[]): ({ project_id: string } | { folder: string })[] =>
  also.map((p) => {
    const folder = folderOfTick(p);
    return folder === null ? { project_id: p.id } : { folder };
  });
