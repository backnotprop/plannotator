/**
 * Reviews' "On this computer" in the address (packages/core/inbox-local-work.ts): the row whose diff is open beside the
 * list, `#reviews&local=<project id>&branch=<name>`, with no `branch` that project's uncommitted changes, or
 * `&local=<project id>&folder=<folder>` a folder's whole work opened from the group's + (`local=` empty: a folder picked
 * through "Another folder…", in no project). App's routeOf and hashOf read and write it through here; a PR's pane
 * (`&stack=`) wins over it.
 */
export interface LocalOpen {
  /** "" only with `folder`: a folder in no project. */
  project: string;
  /** Null: the project folder's uncommitted changes (or, with `folder`, that folder's work). */
  branch: string | null;
  /** A worktree folder, or a folder picked through "Another folder…" (`~/…`). */
  folder?: string | null;
  /**
   * `last`: the checked-out commit's own diff (`&changes=last`, no branch), or with `branch` that branch's last commit
   * by ref. With `folder` (New review's Branch row): one kind of that worktree's changes, read in it.
   */
  changes?: 'last' | 'uncommitted' | 'branch' | null;
  /** The base a whole branch is against (New review's "since"); none: the default branch. */
  base?: string | null;
}

export interface LocalRoutePart {
  local?: LocalOpen | null;
}

export function localRouteOf(params: URLSearchParams): Required<LocalRoutePart> {
  const project = params.get('local') || null;
  const folder = params.has('local') ? params.get('folder') || null : null;
  // New review's Branch row: a worktree's one kind of changes, a branch's last commit, a base picked.
  const kind = params.get('changes');
  const changes: LocalOpen['changes'] = kind === 'last' || kind === 'uncommitted' || kind === 'branch' ? kind : null;
  const base = params.get('base') || null;
  const extra = { ...(changes ? { changes } : {}), ...(base ? { base } : {}) };
  if (folder) return { local: { project: project ?? '', branch: null, folder, ...extra } };
  const branch = params.get('branch') || null;
  return { local: project ? { project, branch, ...extra } : null };
}

/**
 * The address of a piece of local work: `#reviews` + this. Stage 2's New review > Local > Open the diff writes it for
 * the work picked (uncommitted: no `branch`; whole branch: `branch`; last commit: `changes: 'last'`).
 */
export function localHashOf(route: LocalRoutePart): string {
  if (!route.local) return '';
  const extra = (route.local.changes && (route.local.folder || route.local.branch) ? `&changes=${route.local.changes}` : '') + (route.local.base ? `&base=${encodeURIComponent(route.local.base)}` : '');
  if (route.local.folder) return `&local=${encodeURIComponent(route.local.project)}&folder=${encodeURIComponent(route.local.folder)}${extra}`;
  return `&local=${encodeURIComponent(route.local.project)}` + (route.local.branch ? `&branch=${encodeURIComponent(route.local.branch)}${extra}` : route.local.changes === 'last' ? '&changes=last' : '');
}

/** The open row's key, as the list keys its rows (`inboxLocalWorkKey`); the last commit is no row of its own. */
export const localOpenKey = (open: LocalOpen | null | undefined): string | null => (open ? (open.folder ? `${open.project}::${open.folder}${open.changes ? `#${open.changes}` : ''}${open.base ? `@${open.base}` : ''}` : `${open.project}:${open.branch ?? ''}${open.changes === 'last' ? '#last' : ''}${open.base ? `@${open.base}` : ''}`) : null);

/**
 * What PullsPage takes from the address (App's Reviews list): the open stack, the layer its row shows selected (the open
 * one, or the one whose diff closed back to the stack), and an "On this computer" row's diff, never beside a thread.
 */
export function pullsPageAddress(
  route: LocalRoutePart & { stack?: string | null; layer?: string | null; backLayer?: string | null },
  threadId: string | null,
): { stackId: string | null; layerId: string | null; local: LocalOpen | null } {
  return { stackId: route.stack ?? null, layerId: route.layer ?? route.backLayer ?? null, local: threadId ? null : (route.local ?? null) };
}
