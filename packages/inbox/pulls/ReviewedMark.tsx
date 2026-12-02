/**
 * The Reviewed mark's look (reviewedMarks.ts): a row's status at its end, icon and word ("Reviewed", a green check; or
 * "New commits", in the warning tone, once a marked PR moved on), and the PR page's Reviewed toggle in its bar, pressed
 * while the PR is marked at its head now (as GitHub's Viewed: new commits leave it unpressed, pressing marks it again).
 */
import { inboxPullIsOpen, type InboxPull, type InboxReviewRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { markReviewedWithToast, NEW_COMMITS_WORD, pullsLook, REVIEWED_WORD, reviewedLook, useReviewedMarks, type ReviewedLook } from './reviewedMarks';
import type { Toast } from './hiddenPulls';

/** A row's open PRs (never a merged or closed layer of its stack): what its look is read from. */
const rowOpenPulls = (row: InboxReviewRow): InboxPull[] => row.stacks.flatMap((stack) => stack.layers.filter((layer) => row.pull_keys.includes(layer.key) && inboxPullIsOpen(layer)));

/** A Reviews row's look: every open PR of it marked (a stack's every open layer), else none. */
export function useRowReviewedLook(row: InboxReviewRow): ReviewedLook | null {
  return pullsLook(rowOpenPulls(row), useReviewedMarks());
}

/** One PR's look (an unfolded stack's layer's row). */
export function usePullReviewedLook(pull: InboxPull): ReviewedLook | null {
  const marks = useReviewedMarks();
  return inboxPullIsOpen(pull) ? reviewedLook(marks[pull.key], pull.head_sha) : null;
}

/** The status at a row's end: icon and word; a screen reader hears the word after a comma. */
export function ReviewedStatus({ look }: { look: ReviewedLook }) {
  return (
    <span className="ib-rvr-rv" data-reviewed-look={look}>
      <Icon name={look === 'reviewed' ? 'checkCircle' : 'refresh'} size={13} />
      <span className="ib-sr">, </span>
      {look === 'reviewed' ? REVIEWED_WORD : NEW_COMMITS_WORD}
    </span>
  );
}

/**
 * The PR page's toggle, in its bar beside Hide: "Reviewed", pressed while the PR is marked at its head now. Only for an
 * open PR. A refused write puts it back, and the toast says the server's words.
 */
export function ReviewedToggle({ pr, phone, onToast }: { pr: InboxPull; phone: boolean; onToast?: Toast }) {
  const marks = useReviewedMarks();
  if (!inboxPullIsOpen(pr)) return null;
  const pressed = reviewedLook(marks[pr.key], pr.head_sha) === 'reviewed';
  const toggle = () => void markReviewedWithToast([pr], !pressed, onToast);
  const button = (
    <button type="button" className="ib-pr-ext ib-lp-rv" aria-pressed={pressed} onClick={toggle} data-pulls-reviewed={pressed ? 'on' : 'off'}>
      <Icon name="checkCircle" size={15} />
      {phone ? <span className="ib-sr">{REVIEWED_WORD}</span> : REVIEWED_WORD}
    </button>
  );
  return phone ? <Tip content={REVIEWED_WORD}>{button}</Tip> : button;
}
