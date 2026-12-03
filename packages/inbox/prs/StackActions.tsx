/**
 * A stack's page offers what a single PR's page does (the owner, 2026-12-03: "treat stacked PRs like normal PRs … same
 * ergonomics"): the launchpad's own row (pulls/LaunchpadActions.tsx), under the stack's title, for the whole stack.
 * - Open the diff: the whole stack, base branch to its top open layer (the PR view's `stack` view). A row still opens its
 *   own layer's diff.
 * - Guided review and Picture it: the New review box filled in with the stack (`reviewBoxPull`), whose hand-off asks for
 *   a guided review (or a Picture page) of the whole stack's diff, walked layer by layer; with a live review thread,
 *   that thread is asked, as on a PR's page. The stack's one review thread is `stackLink`'s.
 * - Start a thread is not offered for a stack: that thread becomes one PR's page (PullThreadStart.tsx).
 * A linked machine's stack (its layers carry `machine`) starts no review from here: New review starts its agent on
 * this computer, in one of this computer's projects, as a single PR's page does (prs/sheetModel.ts `tileOpens`).
 */
import type { InboxPull, InboxPullStack, InboxPullsAnswer } from '@plannotator/core/inbox-types';
import { reviewBoxPull, type ReviewBoxPull } from '../compose/reviewBox';
import { LaunchpadActions } from '../pulls/LaunchpadActions';
import { openLayers, stackProjects } from '../pulls/model';
import { stackLink } from '../pulls/topology';
import type { PullViewScope } from '../pulls/viewScope';

/** What the row's asks open: the New review box, a thread, its guided review or its Picture page. */
export interface StackReview {
  onNewReview: (pick: ReviewBoxPull, opener: HTMLElement, ask?: 'picture_it') => void;
  onOpenThread: (threadId: string) => void;
  onOpenGuide: (threadId: string, messageId: string) => void;
  onOpenPicture: (threadId: string, attachmentId: string | null, messageId: string) => void;
  /** A live thread was asked: read the list again, so the row says it is on its way. */
  onAsked: () => void;
}

export function StackActions({
  stack,
  board,
  review,
  now,
  onOpenLayer,
}: {
  stack: InboxPullStack;
  board: Partial<Pick<InboxPullsAnswer, 'links' | 'projects'>> | null;
  review: StackReview;
  now: number;
  onOpenLayer: (pull: InboxPull, scope?: PullViewScope) => void;
}) {
  const open = openLayers(stack);
  const top = open[open.length - 1];
  if (!top) return null;
  const links = board?.links ?? {};
  const here = open.every((layer) => !layer.machine);
  const projects = here && board?.projects ? stackProjects({ projects: board.projects }, stack) : [];
  const link = here ? stackLink(stack, links) : null;
  const ended = link?.agent?.ended === true;
  const pick = reviewBoxPull(stack, { reviewed: false, thread_id: null, link, review: null }, links, projects);
  const start =
    projects.length > 0 && (!link || ended)
      ? { onStart: (opener: HTMLElement) => review.onNewReview(pick, opener), onPictureIt: (opener: HTMLElement) => review.onNewReview(pick, opener, 'picture_it') }
      : null;
  return (
    <div className="ib-prst-acts" data-pr-stack-actions="">
      <LaunchpadActions
        stack={pick.stack}
        pr={top}
        link={link}
        now={now}
        start={start}
        onDiff={() => onOpenLayer(top, open.length > 1 ? 'stack' : 'layer')}
        onThread={review.onOpenThread}
        onGuide={review.onOpenGuide}
        onPicture={(thread, page) => review.onOpenPicture(thread, page.attachment_id, page.message_id)}
        onAsked={review.onAsked}
      />
    </div>
  );
}
