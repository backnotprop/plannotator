/**
 * X profile hover cards: a link to `https://x.com/<handle>` (or twitter.com, www., mobile.) gets a small card with X's
 * mark, the @handle and Open on X, through the ref card providers seam (utils/refCardProviders.ts). No lookup at all:
 * the answer is made here from the link (`local`), so the host's transport is never asked and nothing is fetched. A
 * post (`/<handle>/status/<id>`) or one of X's own pages gets no card. Registered where the profile cards are.
 */
import type { ForgeRef, ForgeRefCardData } from '@plannotator/core/forge-ref-card';
import { parseXProfileUrl, type XProfileCardData } from '@plannotator/core/forge-profile-card';
import { XProfileCardView } from '../components/XProfileCardView';
import type { RefCardProvider } from './refCardProviders';

export const xProfileCardProvider: RefCardProvider = {
  parse: (href) => {
    const ref = parseXProfileUrl(href);
    return ref ? (ref as unknown as ForgeRef) : null;
  },
  owns: (ref) => (ref.platform as string) === 'x',
  View: XProfileCardView,
  label: () => 'X profile',
  onlyWithData: true,
  local: (ref) => {
    const data: XProfileCardData = { platform: 'x', handle: ref.owner, url: `https://x.com/${ref.owner}`, title: `@${ref.owner}` };
    return { ok: true, fetchedAt: Date.now(), data: data as unknown as ForgeRefCardData };
  },
};
