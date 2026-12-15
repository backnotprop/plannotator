import type { CoordinatorTot } from '../../shared/inbox/coordinator-tot';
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

/** Each crew member's picture (the crew's order and keys: packages/shared/inbox/coordinator-tot.ts). */
export const TOT_ART: Record<CoordinatorTot, string> = {
  'classic-totman': classicTotman,
  'release-captain': releaseCaptain,
  'mail-carrier': mailCarrier,
  'pr-reviewer': prReviewer,
  'security-guard': securityGuard,
  librarian,
  'build-engineer': buildEngineer,
  detective,
  artist,
  'night-owl': nightOwl,
  'rocket-pilot': rocketPilot,
  photographer,
};

/** What a screen reader says for each: the picker's choices. */
export const TOT_NAMES: Record<CoordinatorTot, string> = {
  'classic-totman': 'Classic Tot',
  'release-captain': 'Release captain',
  'mail-carrier': 'Mail carrier',
  'pr-reviewer': 'PR reviewer',
  'security-guard': 'Security guard',
  librarian: 'Librarian',
  'build-engineer': 'Build engineer',
  detective: 'Detective',
  artist: 'Artist',
  'night-owl': 'Night owl',
  'rocket-pilot': 'Rocket pilot',
  photographer: 'Photographer',
};
