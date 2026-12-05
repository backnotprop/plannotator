/**
 * Profile hover cards: a link to a person or an organisation (`https://github.com/<login>`,
 * `https://<gitlab host>/<name>`) gets a card through the ref card providers seam (utils/refCardProviders.ts), fetched
 * by the host's own ref transport like an issue card (its server reads it with gh / glab: packages/shared/profile-cards.ts).
 * Only with data: a name nobody has, a site page, or a host this computer does not read shows nothing and the link
 * stays plain. Registered where the forge cards are (the Inbox, plan review and annotate, code review).
 */
import { isProfileRef, parseForgeProfileUrl, profileAsForgeRef } from '@plannotator/core/forge-profile-card';
import { ProfileRefCardView } from '../components/ProfileRefCardView';
import type { RefCardProvider } from './refCardProviders';

export const profileLinkCardProvider: RefCardProvider = {
  parse: (href) => {
    const ref = parseForgeProfileUrl(href);
    return ref ? profileAsForgeRef(ref) : null;
  },
  owns: (ref) => isProfileRef(ref as { kind: string }) && (ref.platform === 'github' || ref.platform === 'gitlab'),
  View: ProfileRefCardView,
  label: (ref) => `${ref.platform === 'gitlab' ? 'GitLab' : 'GitHub'} profile @${ref.owner}`,
  onlyWithData: true,
};
