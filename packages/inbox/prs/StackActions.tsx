/**
 * A stack's page offers what a single PR's page does (the owner, 2026-12-03: "treat stacked PRs like normal PRs … same
 * ergonomics"): the launchpad's own row (pulls/LaunchpadActions.tsx), right after the stack's header, for the whole stack.
 * - Open the diff: the whole stack, base branch to its top open layer (the PR view's `stack` view). A row still opens its
 *   own layer's diff.
 * - Guided review and Picture it: the New review box filled in with the whole stack (`reviewBoxPull`), whose hand-off
 *   asks for a guided review (or a Picture page) of the whole stack's diff, walked layer by layer. With the stack's
 *   live review thread, that thread is asked, as on a PR's page.
 * - The stack's review thread (`stackReview`): a real review (not a thread that only named a PR, Reviews' own rule,
 *   `linkOnlyNamed`) of every open layer. A thread that reviews one member is that member's, not the stack's: the row
 *   then starts a whole-stack review, and never asks that thread.
 * - Start a thread is not offered for a stack: that thread becomes one PR's page (PullThreadStart.tsx).
 * Where neither ask can work from this computer (a repository that is no project here, a linked machine's stack), only
 * Open the diff is drawn, as a single PR's page there has no launchpad (prs/sheetModel.ts `tileOpens`).
 */
import type { InboxPull, InboxPullLink, InboxPullStack, InboxPullsAnswer, InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { reviewBoxPull, type ReviewBoxPull } from '../compose/reviewBox';
import { LaunchpadActions } from '../pulls/LaunchpadActions';
import { openLayers, stackProjects } from '../pulls/model';
import { linkOnlyNamed, stackLink } from '../pulls/topology';
import type { PullViewScope } from '../pulls/viewScope';
import { useRelativeClock } from '../relativeTime';

/** What the row's asks open: the New review box, a thread, its guided review or its Picture page. */
export interface StackReview {
  onNewReview: (pick: ReviewBoxPull, opener: HTMLElement, ask?: 'picture_it') => void;
  onOpenThread: (threadId: string) => void;
  onOpenGuide: (threadId: string, messageId: string) => void;
  onOpenPicture: (threadId: string, attachmentId: string | null, messageId: string) => void;
  /** A live thread was asked: read the list again (from the server's cache), so the row says it is on its way. */
  onAsked: () => void;
  /** Reviews' rows: which thread only named a PR (`linkOnlyNamed`) and which PRs a review thread owns. */
  reviews?: Pick<InboxReviewsAnswer, 'rows'> | null;
}

/**
 * The stack's own review thread: the stack's link, when it is a review (Reviews does not list the stack as not
 * reviewed) and its thread holds every open layer (each layer's link, and Reviews' row for it when there is one).
 */
export function stackReview(stack: InboxPullStack, links: Readonly<Record<string, InboxPullLink>>, reviews: Pick<InboxReviewsAnswer, 'rows'> | null | undefined): { link: InboxPullLink | null; named: boolean } {
  const link = stackLink(stack, links);
  if (!link) return { link: null, named: false };
  if (linkOnlyNamed(stack, link, reviews)) return { link, named: true };
  const open = openLayers(stack);
  const row = reviews?.rows.find((r) => r.reviewed && r.thread_id === link.thread_id);
  const covers = open.every((layer) => links[layer.key]?.thread_id === link.thread_id && (!row || row.pull_keys.includes(layer.key)));
  return { link: covers ? link : null, named: false };
}

export function StackActions({
  stack,
  board,
  review,
  now: fixed,
  onOpenLayer,
}: {
  stack: InboxPullStack;
  board: Partial<Pick<InboxPullsAnswer, 'links' | 'projects'>> | null;
  review: StackReview;
  /** A fixed time (tests); else the shared minute clock, so the lines' times move as on a PR's page. */
  now?: number;
  onOpenLayer: (pull: InboxPull, scope?: PullViewScope) => void;
}) {
  const clock = useRelativeClock(fixed === undefined);
  const open = openLayers(stack);
  const top = open[open.length - 1];
  if (!top) return null;
  const links = board?.links ?? {};
  const here = open.every((layer) => !layer.machine);
  const projects = here && board?.projects ? stackProjects({ projects: board.projects }, stack) : [];
  const { link, named } = here ? stackReview(stack, links, review.reviews) : { link: null, named: false };
  const ended = link?.agent?.ended === true;
  // A new review is of the whole stack; after the stack's review thread ended, of the layers that thread had.
  const pick = reviewBoxPull(stack, { reviewed: false, thread_id: null, link: named ? null : link, review: null }, named || !link ? {} : links, projects);
  const start =
    projects.length > 0 && (!link || ended || named)
      ? { onStart: (opener: HTMLElement) => review.onNewReview(pick, opener), onPictureIt: (opener: HTMLElement) => review.onNewReview(pick, opener, 'picture_it') }
      : null;
  return (
    <div className="ib-prst-acts" data-pr-stack-actions="">
      <LaunchpadActions
        stack={pick.stack}
        pr={top}
        link={link}
        mentioned={named}
        asks={!!start || (!!link && !ended && !named)}
        now={fixed ?? clock}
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
