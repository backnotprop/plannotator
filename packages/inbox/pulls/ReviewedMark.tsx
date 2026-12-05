/**
 * The Reviewed mark's look (reviewedMarks.ts): a row's leading icon in place of its PR's ("Reviewed", a green check; or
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

/**
 * A marked row's leading mark, in place of its PR's (or stack's) icon (the owner's pick, 2026-12-02, "B · In place of
 * the PR icon"): a green check, or the refresh mark in the warning tone. Its word is its name and its tooltip; the
 * row's slot keeps its width, so titles stay in one column.
 */
export function ReviewedMarkIcon({ look, size }: { look: ReviewedLook; size: number }) {
  const word = look === 'reviewed' ? REVIEWED_WORD : NEW_COMMITS_WORD;
  return (
    <Tip content={word}>
      <span className="ib-rvr-rv" data-reviewed-look={look} role="img" aria-label={word}>
        <Icon name={look === 'reviewed' ? 'checkCircle' : 'refresh'} size={size} />
      </span>
    </Tip>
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
