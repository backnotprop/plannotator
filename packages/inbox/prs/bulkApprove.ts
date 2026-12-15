/**
 * Bulk Approve (the owner's ask, 2026-12-02: "Bulk actions, merge all, close all, approve all, from a multiselect"),
 * on Reviews' picks and the Pull requests board's alike: which of the picked PRs are approved and why each of the
 * others is not, in the words the bar, its confirm and the report show. Pure: the bars ask it, the tests table it.
 *
 * Approve is the PR page's own approval (`POST /api/inbox/pulls/review`, `action: "approve"`, no words, at the head
 * the window shows), one PR at a time (bulkActions.ts). What the single action never offers is left out here with its
 * words: the person's own PR where the forge refuses its author's approval (decisionSpec's muted Approve), and a PR a
 * linked machine lists (the review route does not go through the door: approve it there). The rest the forge decides.
 */
import { inboxPullIsOpen, type InboxPull } from '@plannotator/core/inbox-types';
import { getPRPlatformCapabilities } from '../../shared/pr-types';

export interface ApprovePlan {
  /** What is approved, in the order given. */
  approve: InboxPull[];
  /** The rest, each with why (a whole sentence). */
  skip: { pull: InboxPull; why: string }[];
}

/** "You can't approve your own pull request on GitHub." (the PR page's words, decisionSpec.ts `selfReason`). */
export function ownApproveWhy(pull: Pick<InboxPull, 'platform'>): string {
  const caps = getPRPlatformCapabilities({ platform: pull.platform });
  return `You can't approve your own ${caps.changeLabel === 'MR' ? 'merge request' : 'pull request'} on ${caps.label}.`;
}

/** "Approve it on Studio." A linked machine's PR: its own gh / glab approves it there. */
export function approveThereWhy(machine: string): string {
  return `Approve it on ${machine}.`;
}

/** Why a picked open PR is not approved from here; null when it is. */
export function cantApproveWhy(pull: InboxPull, machines: Readonly<Record<string, { name?: string }>> | undefined): string | null {
  // Bitbucket's reviews are posted on Bitbucket (the server refuses them here).
  if (pull.platform === 'bitbucket') return approveThereWhy('Bitbucket');
  if (pull.mine && getPRPlatformCapabilities({ platform: pull.platform }).selfReviewBlocked) return ownApproveWhy(pull);
  if (pull.machine) return approveThereWhy(machines?.[pull.machine]?.name ?? 'Another machine');
  return null;
}

/** The picked PRs (in the order on screen) split into what is approved and what is not, each with its reason. */
export function approvePlan(picked: readonly InboxPull[], machines?: Readonly<Record<string, { name?: string }>>): ApprovePlan {
  const plan: ApprovePlan = { approve: [], skip: [] };
  for (const pull of picked) {
    if (!inboxPullIsOpen(pull)) continue;
    const why = cantApproveWhy(pull, machines);
    if (why) plan.skip.push({ pull, why });
    else plan.approve.push(pull);
  }
  return plan;
}

/** The confirm's words, Merge's (bulkMerge.ts `confirmWords`) for an approval, which can't be taken back from here. */
export function approveConfirmWords(count: number, phone: boolean): string {
  return phone
    ? `Tap again to approve ${count}. An approval can’t be taken back here.`
    : `Click again to approve ${count} ${count === 1 ? 'pull request' : 'pull requests'}. An approval can’t be taken back here.`;
}
