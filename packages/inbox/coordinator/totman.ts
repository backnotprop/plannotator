import { COORDINATOR_TOTMEN, type CoordinatorTotman } from '../../shared/inbox/coordinator-types';
import classicTotman from '../assets/totman/classic-totman.svg';
import releaseCaptain from '../assets/totman/release-captain.svg';
import mailCarrier from '../assets/totman/mail-carrier.svg';
import prReviewer from '../assets/totman/pr-reviewer.svg';
import securityGuard from '../assets/totman/security-guard.svg';
import librarian from '../assets/totman/librarian.svg';
import buildEngineer from '../assets/totman/build-engineer.svg';
import detective from '../assets/totman/detective.svg';
import artist from '../assets/totman/artist.svg';
import nightOwl from '../assets/totman/night-owl.svg';
import rocketPilot from '../assets/totman/rocket-pilot.svg';
import photographer from '../assets/totman/photographer.svg';

/** Each Tot's picture and the name the picker gives it, by its id (the record's `totman`). */
export const TOTMEN: Record<CoordinatorTotman, { src: string; label: string }> = {
  'classic-totman': { src: classicTotman, label: 'Classic' },
  'release-captain': { src: releaseCaptain, label: 'Captain' },
  'mail-carrier': { src: mailCarrier, label: 'Mail carrier' },
  'pr-reviewer': { src: prReviewer, label: 'PR reviewer' },
  'security-guard': { src: securityGuard, label: 'Security guard' },
  librarian: { src: librarian, label: 'Librarian' },
  'build-engineer': { src: buildEngineer, label: 'Build engineer' },
  detective: { src: detective, label: 'Detective' },
  artist: { src: artist, label: 'Artist' },
  'night-owl': { src: nightOwl, label: 'Night owl' },
  'rocket-pilot': { src: rocketPilot, label: 'Rocket pilot' },
  photographer: { src: photographer, label: 'Photographer' },
};

/** The chat's own Tot: the chat outlives renames, agent handoffs and changes in the sidebar's order. */
export function totmanIdForChat(chat: string): CoordinatorTotman {
  let hash = 0;
  for (let i = 0; i < chat.length; i++) hash = (Math.imul(hash, 31) + chat.charCodeAt(i)) >>> 0;
  return COORDINATOR_TOTMEN[hash % COORDINATOR_TOTMEN.length]!;
}

/** The Tot a coordinator wears: the person's pick, else its chat's own. */
export const totmanIdOf = (chat: string, picked: CoordinatorTotman | null | undefined): CoordinatorTotman => (picked && TOTMEN[picked] ? picked : totmanIdForChat(chat));

export function totmanForChat(chat: string, picked?: CoordinatorTotman | null): string {
  return TOTMEN[totmanIdOf(chat, picked)].src;
}
