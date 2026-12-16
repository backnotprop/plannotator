/**
 * The one-time "Update Claude Code to use the Inbox" dialog's words and when the page asks for it (the owner,
 * 2026-11-30, option A; the rules in packages/shared/inbox/old-claude-code.ts, the drawing in
 * components/OldClaudeCodeDialog.tsx, the page's gate in oldClaudeCodeAlert.tsx).
 */
import { CLAUDE_CODE_MOD_MIN_VERSION } from '@plannotator/core/inbox-types';
import { soonMayClaim } from './reveal';

export const OLD_CLAUDE_CODE_WORDS = {
  title: 'Update Claude Code to use the Inbox',
  close: 'Got it',
} as const;

/**
 * The line: the Claude Code version found, this Inbox's Plannotator version (named only when it is a release's, so a
 * dev build says "Plannotator") and the floor from its one constant.
 */
export function oldClaudeCodeLine(claudeVersion: string, plannotatorVersion: string | null | undefined): string {
  const ours = plannotatorVersion && /^\d+\.\d+\.\d+/.test(plannotatorVersion) ? `Plannotator ${plannotatorVersion}` : 'Plannotator';
  return `Claude Code ${claudeVersion} is too old for ${ours}, so its sessions can't reach the Inbox. ${CLAUDE_CODE_MOD_MIN_VERSION} or newer works.`;
}

/** What the page knows at the moment it would claim. */
export interface OldClaudeCodeMoment {
  /** The list has loaded on the Inbox page, past the first-run screen and the tour, with no update under way. */
  ready: boolean;
  /** Another dialog, a modal panel, a reply being typed, a question waiting in the open thread (App's `oneTimeHeldBack`). */
  heldBack: boolean;
  /** How long this page has been loaded (ms). */
  pageAge: number;
}

/**
 * The page may claim the dialog now, so it can open at once: ready, nothing over the page, and the "soon" gate of the
 * tab icon and themes dialogs (reveal.ts `soonMayClaim`: the page 15 s old and the tab visible), so a background tab
 * never spends it. No 40-minute gap: it is an alert, not a tip.
 */
export function oldClaudeCodeMayClaim(moment: OldClaudeCodeMoment): boolean {
  // `ready` already says the list is up past the first-run screen.
  return moment.ready && !moment.heldBack && soonMayClaim({ listLoaded: true, firstRun: false }, moment.pageAge);
}
