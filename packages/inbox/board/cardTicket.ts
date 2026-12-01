/**
 * A card's ticket: the number the person knows it by ("#73"), and the page it opens (the issue or pull request on its
 * forge). It is the card's own issue link; a card whose title starts with its number ("#73 Redesign …") shows that number
 * (the title then reads without it); with no number there is no ticket and the card keeps the room for one.
 */
import { inboxCardRefIsLinkOnly, inboxCardRefsOf, type InboxCardRef, type InboxCardWire, type InboxProjectRepo } from '@plannotator/core/inbox-types';
import { shortRef } from './model';

export interface CardTicket {
  /** "#73", "!7", or a tracker's own key ("ACM-148"). */
  label: string;
  /** Where it opens, or null when the card holds no link to it. */
  url: string | null;
  kind: 'pr' | 'issue';
  /** The ref the number comes from, for the state mark. */
  ref: InboxCardRef | null;
  /** The title begins with the number: show the title without it. */
  stripTitle: boolean;
}

const LEAD = /^#(\d+)(?=$|[\s:.\-–—)\]])[\s:.\-–—)\]]*/;

/** The title without its leading "#73" (and the punctuation after it); the whole title when it has none. */
export const titleWithoutNumber = (title: string): string => {
  const rest = title.replace(LEAD, '').trim();
  return rest || title;
};

/** Where issue `number` of a repository lives on its forge (GitHub, GitLab); null for a host it does not know. `/issues/N` also reaches a GitHub pull request. */
export function issueUrl(repo: InboxProjectRepo | null | undefined, number: string): string | null {
  if (!repo?.host || !/^[\w.-]+\/[\w./-]+$/.test(repo.display)) return null;
  if (repo.host === 'github.com' || repo.host.includes('github')) return `https://${repo.host}/${repo.display}/issues/${number}`;
  if (repo.host.includes('gitlab')) return `https://${repo.host}/${repo.display}/-/issues/${number}`;
  return null;
}

export function cardTicket(card: Pick<InboxCardWire, 'title' | 'refs' | 'prs'>, repo?: InboxProjectRepo | null): CardTicket | null {
  const refs = inboxCardRefsOf(card).filter((ref) => !inboxCardRefIsLinkOnly(ref) && (ref.kind === 'issue' || ref.kind === 'pr'));
  const lead = LEAD.exec(card.title);
  if (lead) {
    const label = `#${lead[1]}`;
    const same = refs.find((ref) => shortRef(ref.ref) === label);
    if (same) return { label, url: same.url, kind: same.kind === 'pr' ? 'pr' : 'issue', ref: same, stripTitle: true };
    // Another ref of the same repository tells where the number lives.
    const sibling = refs.find((ref) => /\/(issues|pull)\/\d+/.test(ref.url));
    const url = sibling ? sibling.url.replace(/\/(issues|pull)\/\d+.*$/, `/issues/${lead[1]}`) : issueUrl(repo, lead[1]!);
    return { label, url, kind: 'issue', ref: null, stripTitle: true };
  }
  const issue = refs.find((ref) => ref.kind === 'issue');
  if (!issue) return null;
  return { label: shortRef(issue.ref), url: issue.url, kind: 'issue', ref: issue, stripTitle: false };
}
