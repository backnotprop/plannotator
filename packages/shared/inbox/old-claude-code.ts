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
 *
 * Not due before the Inbox has run `OLD_CLAUDE_CODE_GRACE_MS` with no Claude Code poll: right after a restart or an
 * update the running sessions are still waiting out their reconnect backoff, so "none polled" says nothing yet.
 */

/**
 * How long the Inbox runs before the dialog can be due: longer than the plugin's reconnect backoff cap
 * (`BRIDGE_RETRY_MS.max`, 60 s, apps/hook/hooks/mod/controller.ts), so every running Claude Code session that can poll
 * has polled by then. Only the dialog waits for it; Settings → Agents says "Not connected" at once.
 */
export const OLD_CLAUDE_CODE_GRACE_MS = 3 * 60_000;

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
  /** How long this Inbox has been running (ms). */
  upMs: number;
}

/**
 * What `GET /api/inbox/agents` reports as `old_claude_code`: the version, while the dialog was never shown and the
 * Inbox has run the grace; else null.
 */
export function oldClaudeCodeDue(state: OldClaudeCodeState): { version: string } | null {
  return state.tooOld && !state.saved?.shownAt && state.upMs >= OLD_CLAUDE_CODE_GRACE_MS ? { version: state.tooOld } : null;
}

/**
 * `old_claude_code_in_ms`: while only the grace keeps it from being due (the signal holds now, never shown), how long
 * until it ends, so the page reads the agents once more then; else null.
 */
export function oldClaudeCodeDueInMs(state: OldClaudeCodeState): number | null {
  return state.tooOld && !state.saved?.shownAt && state.upMs < OLD_CLAUDE_CODE_GRACE_MS ? OLD_CLAUDE_CODE_GRACE_MS - state.upMs : null;
}

/**
 * A page about to show the dialog claims it at `at`. `show`: the page draws it. `save`: what to write to config.json
 * (`inboxReveals.old_claude_code`), or null for nothing. The same page's key again (a retry after a lost answer) is
 * shown it again without a write; any other claim once it is stamped gets no, and so does a claim with no signal now
 * or inside the grace.
 */
export function oldClaudeCodeClaim(state: OldClaudeCodeState, key: string | null, at: string): { show: boolean; save: OldClaudeCodeSaved | null } {
  if (key && state.saved?.shownAt && state.saved.key === key) return { show: true, save: null };
  const due = oldClaudeCodeDue(state);
  if (!due) return { show: false, save: null };
  return { show: true, save: { shownAt: at, ...(key ? { key } : {}), version: due.version } };
}
