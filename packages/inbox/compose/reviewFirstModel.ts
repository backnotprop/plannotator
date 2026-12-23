/**
 * New review asks what first (option A, "Pick first"; ReviewFirst.tsx draws it): what Local's first step picks and
 * where each of its two ways forward goes. Pure, so it is tested without a window.
 */
import type { InboxReviewChanges } from '@plannotator/core/inbox-types';
import { tildePath } from '../format';
import type { LocalOpen } from '../pulls/localRoute';
import type { LaunchProject } from './model';
import type { ReviewBoxRequest, ReviewSummary } from './reviewBox';

/** The folder picked: one of the Inbox's projects, or a folder it has not seen (from the folder browser, `~/…`). */
export type ReviewFolder = { kind: 'project'; id: string; name: string } | { kind: 'folder'; path: string; name: string };

/**
 * Only the plain door asks first: one that names its work (a PR, a branch, a project's changes) or an agent's job
 * (Picture it) goes straight to the box, and so does a box reopened on words typed and left there (`kept`): they wait
 * in today's box, where they were.
 */
export const reviewAsksFirst = (box: ReviewBoxRequest | null | undefined, kept: { body: string; threadName: string | null }): boolean =>
  !!box && !box.pick && !box.branch && !box.project && !box.comments && !box.ask && !kept.body.trim() && !kept.threadName;

/** What the Folder menu lists, from the sessions read: the projects agents can start in, else the live agents' projects. */
export interface ReviewFolderSource {
  launch?: { projects: readonly LaunchProject[] };
  projects: readonly { project: { id: string | null; name: string; root: string | null } }[];
}

/** The Inbox's projects, the most recently active first (the launch block's order). */
export function reviewFolders(model: ReviewFolderSource | null | undefined): LaunchProject[] {
  if (!model) return [];
  if (model.launch) return [...model.launch.projects];
  return model.projects.flatMap(({ project }) => (project.id && project.root ? [{ id: project.id, name: project.name, root: project.root, exists: true }] : []));
}

/** The folder it opens on: the project the person is looking at, else the most recently active one. Null: none known. */
export function reviewFolderDefault(projects: readonly LaunchProject[], current: { id: string | null } | null): ReviewFolder | null {
  const project = projects.find((p) => p.exists && p.id === current?.id) ?? projects.find((p) => p.exists);
  return project ? { kind: 'project', id: project.id, name: project.name } : null;
}

/** A folder picked in the browser that is one of the Inbox's projects is that project. */
export function reviewFolderOfPath(projects: readonly LaunchProject[], path: string, name: string, home: string | null): ReviewFolder {
  const known = projects.find((p) => p.exists && tildePath(p.root, home) === path);
  return known ? { kind: 'project', id: known.id, name: known.name } : { kind: 'folder', path, name };
}

/**
 * Where Open the diff goes: the review page for the project's changes (uncommitted: no branch; last commit:
 * `changes: 'last'`; whole branch: the branch the summary read). A folder the Inbox has not seen opens its work as the
 * Reviews +'s "Another folder…" does. Null: not yet (the whole branch before its branch is read).
 */
export function reviewOpenOf(folder: ReviewFolder | null, changes: InboxReviewChanges, summary: ReviewSummary): LocalOpen | null {
  if (!folder) return null;
  if (folder.kind === 'folder') return { project: '', branch: null, folder: folder.path };
  if (changes === 'last') return { project: folder.id, branch: null, changes: 'last' };
  if (changes === 'uncommitted') return { project: folder.id, branch: null };
  return summary?.branch ? { project: folder.id, branch: summary.branch } : null;
}

/** Nothing to open: the summary says no changes, or not a git repository. Unread (or unreadable): the page says. */
export const reviewNothingToOpen = (summary: ReviewSummary): boolean => !!summary && (!summary.git || summary.files === 0);

/**
 * Review with an agent: To in the project picked, never another project's agent. A live agent there (the one last sent
 * to first), else a new session there where one can start; null: none (To stays empty and says no agent is running).
 * A folder the Inbox has not seen has no known changes to hand an agent: only Open the diff is offered for it, as the
 * Reviews +'s "Another folder…" only opens it (`reviewWithAgentFor`).
 */
export function reviewToIn(
  targets: readonly { session: string; project: { id: string | null } }[],
  launch: { agents: readonly { agent: string }[]; projects: readonly { id: string; exists?: boolean }[] } | null | undefined,
  folder: Extract<ReviewFolder, { kind: 'project' }>,
  lastSent: string | null,
): { session: string } | { agent: string; projectId: string } | null {
  const here = targets.filter((t) => t.project.id === folder.id);
  const live = here.find((t) => t.session === lastSent) ?? here[0];
  if (live) return { session: live.session };
  const agent = launch?.agents[0];
  if (!agent) return null;
  return launch.projects.some((p) => p.id === folder.id && p.exists !== false) ? { agent: agent.agent, projectId: folder.id } : null;
}

/** Review with an agent is offered unless the folder picked is one the Inbox has not seen (its changes are not known). */
export const reviewWithAgentFor = (folder: ReviewFolder | null): boolean => folder?.kind !== 'folder';
