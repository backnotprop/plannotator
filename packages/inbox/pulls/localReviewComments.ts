/**
 * The person's comments on a piece of this computer's work in the review page (LocalReview.tsx), with no thread and
 * no agent: kept by the Inbox per project and kind of work (`/api/inbox/reviews/local/comments`, server
 * inbox-local-review.ts), so they outlive the page and a restart; handed to New review by Send to an agent.
 *
 * Lines gone: a comment is MARKED, never dropped. A line comment carries a stamp of the patch it was written on and the
 * code at its lines (`captureAnchor`); on another patch it stays on its lines only while that code reads the same there
 * (`reanchorCodeAnnotations`), else it is `outdated`: not drawn on the diff, listed in the panel as "Written on older
 * code", and sent to the agent with the export's own outdated line.
 */
import type { DiffFile } from '@plannotator/core/diff-files';
import type { InboxReviewChanges } from '@plannotator/core/inbox-types';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { captureAnchor, reanchorCodeAnnotations } from '@plannotator/ui/utils/codeAnnotationAnchor';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { GUIDE_GLOBAL_COMMENTS_HEADING, LINE_NUMBERS_NOTE, guideCommentSections } from '../attachments';
import type { LocalOpen } from './localRoute';

/**
 * Which work: a project, New review's kind, the branch for a branch's whole diff (or a branch's last commit read by
 * ref), and a worktree's folder for that worktree's own changes (the project's own checkout names none).
 */
export interface LocalReviewWork {
  project: string;
  changes: InboxReviewChanges;
  branch: string | null;
  folder?: string | null;
  /** Whole branch only: a base New review's "since" picked, when it is not the default branch (none: the default). */
  base?: string | null;
}

/** The work a row's address names (not a folder's: New review has no folder to review). */
export function localReviewWorkOf(open: LocalOpen): LocalReviewWork {
  if (open.folder && open.changes) return { project: open.project, changes: open.changes, branch: null, folder: open.folder, ...(open.changes === 'branch' && open.base ? { base: open.base } : {}) };
  if (open.branch) return { project: open.project, changes: open.changes === 'last' ? 'last' : 'branch', branch: open.branch, ...(open.changes !== 'last' && open.base ? { base: open.base } : {}) };
  return { project: open.project, changes: open.changes === 'last' ? 'last' : 'uncommitted', branch: null };
}

/**
 * What names the work on the wire, the ONE place both the read's query and the write's body come from, so a write can
 * never land on other work than the read (a worktree's on the checkout's). The default base names none.
 */
export function localReviewWorkFields(work: LocalReviewWork): Record<string, string> {
  return { project: work.project, changes: work.changes, ...(work.branch ? { branch: work.branch } : {}), ...(work.folder ? { folder: work.folder } : {}), ...(work.base && work.changes === 'branch' ? { base: work.base } : {}) };
}

/**
 * A work's own name, as the server keys it (inbox-local-review.ts `localReviewKey`): the same work in two windows is
 * one, a worktree's never the checkout's, a base picked never the default's. Work on the default base keys as before.
 */
export const localReviewWorkKey = (work: LocalReviewWork) => `${work.project}:${work.changes}:${work.branch ?? ''}${work.base && work.changes === 'branch' ? `@${work.base}` : ''}${work.folder ? `:${work.folder}` : ''}`;

const workQuery = (work: LocalReviewWork) => new URLSearchParams(localReviewWorkFields(work)).toString();

/** The comments kept for the work, and the revision a write on them names. */
export interface LocalReviewKept {
  comments: CodeAnnotation[];
  rev: number;
}

export async function readLocalReviewComments(work: LocalReviewWork, signal?: AbortSignal): Promise<LocalReviewKept> {
  const answer = await get<{ comments?: unknown; rev?: unknown }>(inboxUrl('/reviews/local/comments', workQuery(work)), signal);
  return { comments: Array.isArray(answer.comments) ? (answer.comments as CodeAnnotation[]) : [], rev: typeof answer.rev === 'number' ? answer.rev : 0 };
}

/**
 * Keeps the comments for the work, all of them (none: forgotten), made on revision `rev`; answers the new one. Another
 * window's write since: refused (`local_review_stale`), nothing written.
 */
export async function keepLocalReviewComments(work: LocalReviewWork, comments: readonly CodeAnnotation[], rev: number): Promise<{ rev: number }> {
  const answer = await post<{ rev?: unknown }>(inboxUrl('/reviews/local/comments'), { ...localReviewWorkFields(work), rev, comments });
  return { rev: typeof answer.rev === 'number' ? answer.rev : 0 };
}

/** A short stamp of a patch: a comment written on it says so (`anchorSnapshot`). */
export function patchStamp(patch: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < patch.length; i++) hash = Math.imul(hash ^ patch.charCodeAt(i), 0x01000193);
  return `${patch.length}:${(hash >>> 0).toString(36)}`;
}

/** A new line comment, with the patch and the code it is on. A file's or the whole review's is kept as it is. */
export function anchoredComment(annotation: CodeAnnotation, stamp: string, files: readonly DiffFile[]): CodeAnnotation {
  if ((annotation.scope ?? 'line') !== 'line') return annotation;
  return { ...annotation, anchorSnapshot: stamp, ...captureAnchor(annotation, files) };
}

/**
 * The kept comments against the diff read now: each line comment still on its code (re-stamped), or marked outdated.
 * `changed`: something was marked, so the store is told.
 */
export function placeLocalComments(comments: readonly CodeAnnotation[], stamp: string, files: readonly DiffFile[]): { comments: CodeAnnotation[]; changed: boolean } {
  const next = reanchorCodeAnnotations(comments, files, { currentSnapshot: stamp, patchChanged: true });
  return { comments: next, changed: next !== comments };
}

/** Drawn on the diff: a line comment not outdated, a file's while its file is, the whole review's always. */
export function localCommentHere(comment: CodeAnnotation, files: readonly DiffFile[]): boolean {
  const scope = comment.scope ?? 'line';
  if (scope === 'line') return !comment.outdated;
  return scope !== 'file' || files.some((file) => file.path === comment.filePath);
}

/**
 * What the agent receives after New review's own words: the person's comments in the shape a review's feedback has
 * (a heading, a line saying what follows, then the review app's sections: global comments, then one per file). The
 * line says only what is there, as the guide's feedback does: the global comments when there are some, the sections
 * per file and what their line numbers mean when there are comments on lines.
 */
export function localReviewFeedback(comments: readonly CodeAnnotation[]): string {
  if (comments.length === 0) return '';
  const global = comments.some((c) => c.scope === 'general');
  const onLines = comments.some((c) => c.scope !== 'general');
  const intro = !global
    ? `I left these comments on the diff, one section per file. ${LINE_NUMBERS_NOTE}`
    : !onLines
      ? `I left these comments on the changes as a whole, under "${GUIDE_GLOBAL_COMMENTS_HEADING}".`
      : `I left these comments: first the ${GUIDE_GLOBAL_COMMENTS_HEADING.toLowerCase()}, on the changes as a whole, then the comments on the diff, one section per file. ${LINE_NUMBERS_NOTE}`;
  return `# Feedback on these changes\n\n${intro}\n\n${guideCommentSections(comments)}`.trim();
}
