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

const crew = [classicTotman, releaseCaptain, mailCarrier, prReviewer, securityGuard, librarian, buildEngineer, detective, artist, nightOwl, rocketPilot, photographer];

/** The chat outlives renames, agent handoffs and changes in the sidebar's order. */
export function totmanForChat(chat: string): string {
  let hash = 0;
  for (let i = 0; i < chat.length; i++) hash = (Math.imul(hash, 31) + chat.charCodeAt(i)) >>> 0;
  return crew[hash % crew.length]!;
}
