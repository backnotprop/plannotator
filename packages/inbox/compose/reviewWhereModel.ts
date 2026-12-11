/**
 * New review's Branch row (approval: the owner's pick "C · Pick a branch", 2026-12-08), the model: which checkout or
 * branch a local review is of, and what each of the box's ways forward does with it. The row itself is ReviewWhere.tsx.
 *
 * - The menu lists the project's local branches in two groups: "Checked out" (the project's own checkout first, then
 *   each worktree git lists, "in <folder>", by branch name A to Z; a worktree on no branch by its folder, "no branch")
 *   and "Other branches" ("not checked out", by name A to Z).
 * - A checked-out pick is reviewed in its folder: Uncommitted and Last commit there; Whole branch by its branch's ref
 *   (the same commits), or, on no branch, in its folder.
 * - A pick that is not checked out is reviewed by ref: Last commit and Whole branch; it has no uncommitted changes.
 * - Whole branch is against the default branch, or a base picked from the local branches ("since main").
 * Reads `GET /api/inbox/reviews/local/refs?project=`; the summary, the page and the agent's words all name the same.
 */
import { inboxLocalBranchOk, inboxLocalFolderName, type InboxLocalRefsAnswer, type InboxReviewChanges } from '@plannotator/core/inbox-types';
import type { LocalOpen } from '../pulls/localRoute';
import type { ReviewBoxComments, ReviewBoxRequest } from './reviewBox';

/** What a review is of besides its project and kind: a worktree's folder, a branch by ref, a base. None: as before. */
export interface ReviewWhere {
  /** A worktree's folder (never the project's own checkout, which names none). */
  folder?: string | null;
  /** A branch that is not checked out, read by ref. */
  ref?: string | null;
  /** Whole branch only: the base picked, when it is not the default branch. */
  base?: string | null;
}

/** One entry of the Branch menu. `folder` null: the project's own checkout; `checkout` false: not checked out. */
export interface ReviewBranchItem {
  key: string;
  /** The branch; null: a checkout on no branch (named by its folder). */
  branch: string | null;
  folder: string | null;
  folderName: string | null;
  checkout: boolean;
  /** A worktree's real path (symlinks resolved), the one an agent working in it is known by. */
  real?: string | null;
  /** A worktree a new session may start in (the server's folder opener rules). */
  startable?: boolean;
}

const OWN = 'own';
/** The menu's order within a group: by name, A to Z, whatever the case. */
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * The menu's entries, the project's own checkout first. Empty until the refs are read (or for an older Inbox). A branch
 * the server would refuse (`inboxLocalBranchOk`), and the default branch when it is only a remote one, are absent.
 */
export function reviewBranchItems(answer: InboxLocalRefsAnswer | null): ReviewBranchItem[] {
  if (!answer?.own) return [];
  const startable = new Set(answer.startable ?? []);
  const trees: ReviewBranchItem[] = answer.folders.flatMap((row) => (row.folder && (row.branch === null || inboxLocalBranchOk(row.branch)) ? [{ key: `dir:${row.folder}`, branch: row.branch, folder: row.folder, folderName: inboxLocalFolderName(row.folder), checkout: true, real: row.folder_real ?? null, startable: startable.has(row.folder) }] : []));
  const checkouts: ReviewBranchItem[] = [{ key: OWN, branch: answer.own.branch, folder: null, folderName: inboxLocalFolderName(answer.own.folder), checkout: true }, ...trees.sort((a, b) => byName(reviewBranchTitle(a), reviewBranchTitle(b)))];
  const out = new Set(checkouts.flatMap((item) => (item.branch ? [item.branch] : [])));
  const others = [...(out.has(answer.base) || answer.base_local !== true ? [] : [answer.base]), ...answer.branches.flatMap((row) => (row.branch && !out.has(row.branch) && row.branch !== answer.base ? [row.branch] : []))];
  return [...checkouts, ...[...new Set(others)].filter(inboxLocalBranchOk).sort(byName).map((branch) => ({ key: `ref:${branch}`, branch, folder: null, folderName: null, checkout: false }))];
}

/** The words beside a branch: where it is checked out. */
export const reviewBranchWhere = (item: ReviewBranchItem): string => (item.checkout ? (item.branch ? `in ${item.folderName}` : 'no branch') : 'not checked out');

/** An entry's title: its branch, else (no branch) its folder. */
export const reviewBranchTitle = (item: ReviewBranchItem): string => item.branch ?? item.folderName ?? '';

/** The Tip on Uncommitted for a branch that is not checked out. */
export const reviewNotCheckedOutWhy = (branch: string): string => `${branch} isn't checked out anywhere, so it has no uncommitted changes.`;

/** The bases Whole branch can be against: the default branch first, then the other local branches; never its own. */
export function reviewBases(items: readonly ReviewBranchItem[], defaultBase: string, own: string | null): string[] {
  // The default branch is read as the server's own default, never sent by name; any other must be one the server takes.
  return [...new Set([defaultBase, ...items.flatMap((item) => (inboxLocalBranchOk(item.branch) ? [item.branch] : []))])].filter((name) => name !== own);
}

/** What the pick is, as the box's read, its page and its words take it: none for the project's own checkout on its default base. */
export function reviewWhereOf(item: ReviewBranchItem | null, changes: InboxReviewChanges, base: string | null): ReviewWhere | null {
  if (!item) return null;
  const since = changes === 'branch' && base ? { base } : {};
  if (!item.checkout) return { ref: item.branch, ...since };
  if (item.folder) return { folder: item.folder, ...since };
  return base && changes === 'branch' ? since : null;
}

/** The change summary's read (`GET /api/inbox/reviews/changes`): a worktree's folder, a branch by ref, a base. */
export function reviewWhereRead(where: ReviewWhere | null | undefined, changes: InboxReviewChanges, boxBranch: string | null): { branch?: string; folder?: string; base?: string } | null {
  const branch = where?.ref ?? (changes === 'branch' ? boxBranch : null);
  const read = { ...(branch && changes !== 'uncommitted' ? { branch } : {}), ...(where?.folder ? { folder: where.folder } : {}), ...(where?.base && changes === 'branch' ? { base: where.base } : {}) };
  return Object.keys(read).length > 0 ? read : null;
}

/**
 * Open the diff: the review page's address for the pick. A checkout's Whole branch is its branch by ref (the same
 * commits), on no branch its folder's; a branch not checked out has no Uncommitted (null: nothing to open).
 */
export function reviewWhereOpen(project: string, item: ReviewBranchItem, ownFolder: string, changes: InboxReviewChanges, base: string | null): LocalOpen | null {
  const since = changes === 'branch' && base ? { base } : {};
  if (!item.checkout) {
    if (changes === 'uncommitted' || !item.branch) return null;
    return changes === 'last' ? { project, branch: item.branch, changes: 'last' } : { project, branch: item.branch, ...since };
  }
  if (changes === 'branch') return item.branch ? { project, branch: item.branch, ...since } : { project, branch: null, folder: item.folder ?? ownFolder, changes, ...since };
  if (item.folder) return { project, branch: null, folder: item.folder, changes };
  return changes === 'last' ? { project, branch: null, changes: 'last' } : { project, branch: null };
}

/**
 * The review page's Send to an agent: the box opened on the page's own work, its worktree, branch and base included,
 * with the comments written there. Today's rows (no folder, no base, no branch's last commit) open it as before.
 */
export function reviewBoxOfOpen(open: LocalOpen, comments: ReviewBoxComments | null): ReviewBoxRequest {
  const carried = comments && comments.count > 0 ? { comments } : {};
  if (open.folder && open.changes) {
    // A checkout on no branch: its Whole branch is its folder's; its project's own one names it too.
    return { project: open.project, changes: open.changes, where: { folder: open.folder, ...(open.base ? { base: open.base } : {}) }, ...carried };
  }
  if (open.branch && open.changes === 'last') return { project: open.project, changes: 'last', where: { ref: open.branch }, ...carried };
  if (open.branch) return { branch: { name: open.branch, projectId: open.project }, ...(open.base ? { where: { base: open.base } } : {}), ...carried };
  return { project: open.project, changes: open.changes === 'last' ? 'last' : 'uncommitted', ...carried };
}

/** The `review` field's and the words' folder: a worktree's, never the project's own checkout. */
export const reviewWhereFolder = (where: ReviewWhere | null | undefined): string | null => where?.folder ?? null;

/** A worktree as To looks for it: the path the refs name, its real path, and whether a new session may start in it. */
export interface ReviewToFolder {
  path: string;
  real?: string | null;
  startable: boolean;
}

type ReviewToTarget = { session: string; project: { id: string | null; root?: string | null } };

const pathKey = (path: string) => path.replace(/[\\/]+$/, '') || path;

/**
 * The project's live agents working in the worktree, matched by real path: an agent's folder is its real path
 * (agent-link.ts), the worktree's as git lists it may be another spelling of it (`/tmp/…` for `/private/tmp/…`).
 */
export function reviewLiveInFolder(targets: readonly ReviewToTarget[], projectId: string, folder: ReviewToFolder): ReviewToTarget[] {
  const names = new Set([pathKey(folder.path), ...(folder.real ? [pathKey(folder.real)] : [])]);
  return targets.filter((t) => t.project.id === projectId && !!t.project.root && names.has(pathKey(t.project.root)));
}

/**
 * Review with an agent, for a worktree: To in that folder. A live agent of the project working in it (the one last
 * sent to first), else a new session started in it when one may start there; null: as for the project (`reviewToIn`),
 * the agent then asked to review the folder from where it is (`reviewFolderFromAfar`).
 */
export function reviewToInFolder(
  targets: readonly ReviewToTarget[],
  agent: string | null,
  projectId: string,
  folder: ReviewToFolder,
  folderPath: string,
  lastSent: string | null,
): { session: string } | { agent: string; projectId: string; folder: { path: string; name: string } } | null {
  const here = reviewLiveInFolder(targets, projectId, folder);
  const live = here.find((t) => t.session === lastSent) ?? here[0];
  if (live) return { session: live.session };
  return agent && folder.startable ? { agent, projectId: `folder:${folderPath}`, folder: { path: folderPath, name: inboxLocalFolderName(folder.path) } } : null;
}

/**
 * Whether the message step says the agent reviews the worktree from where it is (`reviewFolderFromAfar`): the request
 * names a worktree (`folder`) and To is an agent that does not work in it, the project's one To fell back to or another
 * the person picked. `session`: To's live agent; `start`: To's new session (in the worktree when it starts there). No
 * To at all (no agent is running): no line.
 */
export function reviewFromAfarShows(targets: readonly ReviewToTarget[], projectId: string, folder: ReviewToFolder, folderPath: string, to: { session: string | null; start: { projectId: string; folder?: { path: string } | null } | null }): boolean {
  if (to.session) return !reviewLiveInFolder(targets, projectId, folder).some((t) => t.session === to.session);
  if (!to.start) return false;
  const names = new Set([folder.path, folder.real, folderPath].flatMap((name) => (name ? [pathKey(name)] : [])));
  return to.start.projectId !== `folder:${folderPath}` && !(to.start.folder && names.has(pathKey(to.start.folder.path)));
}

/** The quiet line when To is an agent that does not work in the worktree. */
export const reviewFolderFromAfar = (folder: string): string => `The agent will be asked to review ${inboxLocalFolderName(folder)} from where it is.`;

/** The words' branch for a worktree: none when it is on no branch (the summary names that `HEAD`). */
export const reviewFolderBranch = (branch: string | null, folder: string | null | undefined): string | null => (folder && branch === 'HEAD' ? null : branch);
