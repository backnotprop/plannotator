/**
 * The one-time "Update Claude Code to use the Inbox" dialog (the owner, 2026-11-30: "we really need to alert the user
 * even a dialog or something"; then option A, a one-time dialog, shown once, in the Inbox window). Pure: the Inbox
 * server (packages/server/inbox.ts) builds the state, reports it on `GET /api/inbox/agents` (`old_claude_code`) and
 * spends the claim (`POST /api/inbox/reveal` `id: "old_claude_code"`).
 *
 * The signal is #4266's (packages/server/inbox-claude-code-floor.ts): Plannotator's Claude Code plugin enabled and its
 * mod on, no Claude Code session has polled this Inbox since it started, and the `claude` New message would start
 * answers `--version` with a version below CLAUDE_CODE_MOD_MIN_VERSION. Anything unknown is no signal.
 *
 * Once means once: the claim stamps config.json `inboxReveals.old_claude_code` and nothing shows it again, not a second
 * window, not a reload, not another too-old version found later. It stands outside the line of one-time dialogs
 * (reveals.ts): it is an alert, so it waits for no 40-minute gap, but the dialogs and tips after it keep the gap from
 * its stamp (the server's `tipShownAt`).
 */

/** What config.json keeps: `inboxReveals.old_claude_code`. */
export interface OldClaudeCodeSaved {
  shownAt?: string;
  key?: string;
  /** The Claude Code version the dialog named. */
  version?: string;
}

export interface OldClaudeCodeState {
  /** The version of the `claude` found too old for the mod now, or null when there is no such signal. */
  tooOld: string | null;
  saved: OldClaudeCodeSaved | undefined;
}

/** What `GET /api/inbox/agents` reports as `old_claude_code`: the version, while the dialog was never shown; else null. */
export function oldClaudeCodeDue(state: OldClaudeCodeState): { version: string } | null {
  return state.tooOld && !state.saved?.shownAt ? { version: state.tooOld } : null;
}

/**
 * A page about to show the dialog claims it at `at`. `show`: the page draws it. `save`: what to write to config.json
 * (`inboxReveals.old_claude_code`), or null for nothing. The same page's key again (a retry after a lost answer) is
 * shown it again without a write; any other claim once it is stamped gets no, and so does a claim with no signal now.
 */
export function oldClaudeCodeClaim(state: OldClaudeCodeState, key: string | null, at: string): { show: boolean; save: OldClaudeCodeSaved | null } {
  if (key && state.saved?.shownAt && state.saved.key === key) return { show: true, save: null };
  const due = oldClaudeCodeDue(state);
  if (!due) return { show: false, save: null };
  return { show: true, save: { shownAt: at, ...(key ? { key } : {}), version: due.version } };
}
