/**
 * A stack's page offers what a single PR's page does (the owner, 2026-12-03: "treat stacked PRs like normal PRs … same
 * ergonomics"): the launchpad's own row (pulls/LaunchpadActions.tsx), right after the stack's header, for the whole stack.
 * - Open the diff: the whole stack, base branch to its top open layer (the PR view's `stack` view). A row still opens its
 *   own layer's diff.
 * - Guided review and Picture it, by the live review threads that hold open layers (`stackReviewThreads`, as Reviews
 *   lists them; a thread that only named a PR, or whose agent ended, is none):
 *   - none: the New review box filled in with the whole stack (`reviewBoxPull`), whose hand-off asks for a guided
 *     review (or a Picture page) of the whole stack's diff, walked layer by layer;
 *   - one, on some or all open layers: the row is that thread's, as a PR's page is its thread's. Both ask it about
 *     the whole stack, which ties every open layer to it (as Reviews already lists the stack under it);
 *   - two or more: neither is drawn, and nothing is started or re-tied from here; each thread has its Thread line.
 * - Start a thread is not offered for a stack: that thread becomes one PR's page (PullThreadStart.tsx).
 * Where neither ask can work from this computer (a repository that is no project here, a linked machine's stack), only
 * Open the diff is drawn, as a single PR's page there has no launchpad (prs/sheetModel.ts `tileOpens`).
 */
import type { InboxPull, InboxPullLink, InboxPullStack, InboxPullsAnswer, InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { reviewBoxPull, type ReviewBoxPull } from '../compose/reviewBox';
import { LaunchpadActions } from '../pulls/LaunchpadActions';
import { openLayers, stackProjects } from '../pulls/model';
import { stackLink } from '../pulls/topology';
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
 * The live review threads that hold the stack's open layers, as Reviews lists them: a layer's link whose agent has not
 * ended and whose thread's Reviews row (a review, not a thread that only named a PR) holds that layer. One link per
 * thread, lowest layer first. With Reviews' rows not read (yet, or the read failed) none is known, so none is asked.
 */
export function stackReviewThreads(stack: InboxPullStack, links: Readonly<Record<string, InboxPullLink>>, reviews: Pick<InboxReviewsAnswer, 'rows'> | null | undefined): InboxPullLink[] {
  const held = new Map<string, InboxPullLink>();
  for (const layer of openLayers(stack)) {
    const link = links[layer.key];
    if (!link || link.agent?.ended === true || held.has(link.thread_id)) continue;
    if (reviews?.rows.some((row) => row.reviewed && row.thread_id === link.thread_id && row.pull_keys.includes(layer.key))) held.set(link.thread_id, link);
  }
  return [...held.values()];
}

/**
 * With no live review thread: the stack's link as the row shows it. A live agent's link is then no review (a thread that
 * only named a PR, or one Reviews' rows, not read, cannot vouch for): named, never asked. An ended agent's thread that
 * held every open layer is shown ended, and a new review takes the layers it had.
 */
function stackLinkShown(stack: InboxPullStack, links: Readonly<Record<string, InboxPullLink>>): { link: InboxPullLink | null; named: boolean } {
  const link = stackLink(stack, links);
  if (!link) return { link: null, named: false };
  if (link.agent?.ended !== true) return { link, named: true };
  return { link: openLayers(stack).every((layer) => links[layer.key]?.thread_id === link.thread_id) ? link : null, named: false };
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
  const threads = here ? stackReviewThreads(stack, links, review.reviews) : [];
  // One live review thread: the row is that thread's, asked about the whole stack (the ask ties every open layer to it).
  // Two or more: nothing is started or re-tied from here; each thread has its line.
  const owner = threads.length === 1 ? threads[0]! : null;
  const { link, named } = owner ? { link: owner, named: false } : threads.length > 1 || !here ? { link: null, named: false } : stackLinkShown(stack, links);
  // A new review is of the whole stack; after the stack's review thread ended, of the layers that thread had.
  const pick = reviewBoxPull(stack, { reviewed: false, thread_id: null, link: named ? null : link, review: null }, named || !link ? {} : links, projects);
  // Reviews' rows not read (yet, or the read failed) while a live thread holds a layer: that thread may be a review, so
  // nothing is started from here until the rows say (a new review would take its layers). Open the diff still works.
  const unknown = !review.reviews && open.some((layer) => links[layer.key] && links[layer.key]!.agent?.ended !== true);
  const start =
    projects.length > 0 && threads.length === 0 && !unknown
      ? { onStart: (opener: HTMLElement) => review.onNewReview(pick, opener), onPictureIt: (opener: HTMLElement) => review.onNewReview(pick, opener, 'picture_it') }
      : null;
  return (
    <div className="ib-prst-acts" data-pr-stack-actions="">
      <LaunchpadActions
        stack={owner ? stack : pick.stack}
        pr={top}
        link={link}
        mentioned={named}
        threads={threads.length > 1 ? threads : []}
        asks={!!start || !!owner}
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
