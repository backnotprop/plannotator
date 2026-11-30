/**
 * The one-time "Update Claude Code to use the Inbox" dialog's words and when the page asks for it (the owner,
 * 2026-11-30, option A; the rules in packages/shared/inbox/old-claude-code.ts, the drawing in
 * components/OldClaudeCodeDialog.tsx, the page's gate in oldClaudeCodeAlert.tsx).
 */
import { CLAUDE_CODE_MOD_MIN_VERSION } from '@plannotator/core/inbox-types';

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

/** What the page knows at one render. */
export interface OldClaudeCodeMoment {
  /** The agents read's `old_claude_code`: the version while the Inbox has it due, else null (or absent from an older Inbox). */
  due: { version: string } | null | undefined;
  /** The list has loaded on the Inbox page, past the first-run screen and the tour, with no update under way. */
  ready: boolean;
  /** Another dialog, a modal panel, a reply being typed, a question waiting in the open thread (App's `oneTimeHeldBack`). */
  heldBack: boolean;
}

/** The page may claim the dialog now. No 40-minute gap: it is an alert, not a tip. */
export function oldClaudeCodeMayClaim(moment: OldClaudeCodeMoment): boolean {
  return !!moment.due?.version && moment.ready && !moment.heldBack;
}
