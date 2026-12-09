/**
 * What the window says about GitHub for super threads, by the server's states (inbox-super.ts `githubStatus`,
 * `counts.last_error_code`), each with at most one action. No React, so a plain test reads it.
 *
 * Follow-up (not built here): "not on this computer" and "not signed in" are fixed outside the Inbox today. The
 * Inbox's Run card (a `:::run` block the person presses) could install the GitHub CLI or start `gh auth login` for
 * them; then these two lines would offer that instead of saying it.
 */
import type { InboxSuperGitHubStatus } from '@plannotator/core/inbox-types';
import { SUPER_WORDS as W } from './words';

/** "3:42 PM" in the person's own clock, or null for a time that does not read. */
export function clockTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** The connection line: its words and its one action (`check`: read the connection again), or none. */
export function githubSays(gh: InboxSuperGitHubStatus): { words: string; action: 'check' | null } {
  switch (gh.state) {
    case 'ok':
      return { words: gh.via === 'gh' ? W.ghViaCli : gh.via === 'env' ? W.ghViaEnv : W.ghSignedIn, action: null };
    case 'gh_missing':
      return { words: W.ghMissing, action: 'check' };
    case 'signed_out':
      return { words: W.ghSignedOut, action: 'check' };
    case 'token_rejected':
      return { words: gh.via === 'env' ? W.ghRejectedEnv : W.ghRejected, action: 'check' };
    case 'rate_limited':
      return { words: W.ghWait(clockTime(gh.retry_at)), action: null };
    default:
      // GitHub's own error text is for the debug log, never the line (the owner's words: plain, no HTTP codes).
      return { words: W.ghError, action: 'check' };
  }
}

/**
 * A super thread whose last check failed (`counts.last_error_code`): the words its top line says in place of its usual
 * facts, and its one action (`settings`: the dialog, where the fix is said; `retry`: ask GitHub again), or none while
 * GitHub asked to wait. Null: the last check did not fail.
 */
export function lastCheckSays(code: string | null | undefined, gh: InboxSuperGitHubStatus | null): { words: string; action: 'settings' | 'retry' | null } | null {
  if (!code) return null;
  switch (code) {
    case 'gh_missing':
      return { words: W.lastMissing, action: 'settings' };
    case 'signed_out':
      return { words: W.lastSignedOut, action: 'settings' };
    case 'token_rejected':
      return { words: W.lastRejected, action: 'settings' };
    case 'rate_limited':
      return { words: W.ghWait(clockTime(gh?.state === 'rate_limited' ? gh.retry_at : null)), action: null };
    default:
      return { words: W.lastFailed, action: 'retry' };
  }
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_REPOS = 50;

/** What is wrong with the repos as typed (the server's own rule, inbox-super.ts `REPO_RE`, at most 50), or null. */
export function reposProblem(repos: readonly string[]): string | null {
  if (repos.some((repo) => !REPO.test(repo))) return W.repoForm;
  return repos.length > MAX_REPOS ? W.reposMany : null;
}
