/**
 * What the window says about GitHub for super threads, by the server's states (inbox-super.ts `githubStatus`,
 * `counts.last_error_code`), each with at most one action. No React, so a plain test reads it.
 *
 * Not signed in, or the sign-in turned down, offers Sign in (Terminal opens running `gh auth login`: signIn.ts); a
 * token in GITHUB_TOKEN that GitHub turned down is not fixed by signing in, so that one offers Check again. A token
 * without the notifications scope (GitHub's 403) comes from the server as `signed_out`: signing in again grants it.
 * Follow-up (not built here): "not on this computer" could install the GitHub CLI for the person the same way; until
 * then it says so and offers Check again.
 */
import type { InboxSuperGitHubStatus } from '@plannotator/core/inbox-types';
import { SUPER_WORDS as W } from './words';

/** "3:42 PM" in the person's own clock, or null for a time that does not read. */
export function clockTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * The connection line: its words and its one action (`check`: read the connection again; `sign_in`: open the sign-in,
 * which the line turns into `check` where no terminal can open in front of the person), or none.
 */
export function githubSays(gh: InboxSuperGitHubStatus, computer: string | null = null): { words: string; action: 'check' | 'sign_in' | null } {
  switch (gh.state) {
    case 'ok':
      return { words: gh.via === 'gh' ? W.ghViaCli : gh.via === 'env' ? W.ghViaEnv : W.ghSignedIn, action: null };
    case 'gh_missing':
      // `computer`: the linked computer the connection is (null: this one).
      return { words: computer ? W.ghMissingOn(computer) : W.ghMissing, action: 'check' };
    case 'signed_out':
      return { words: W.ghSignedOut, action: gh.via === 'env' ? 'check' : 'sign_in' };
    case 'token_rejected':
      return gh.via === 'env' ? { words: W.ghRejectedEnv, action: 'check' } : { words: W.ghRejected, action: 'sign_in' };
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
 * GitHub asked to wait. Null: the last check did not fail. `app`: the app's name for a super thread that watches one
 * (its codes are Composio's): its words name that app, never GitHub.
 */
export function lastCheckSays(code: string | null | undefined, gh: InboxSuperGitHubStatus | null, app?: string | null, computer: string | null = null): { words: string; action: 'settings' | 'retry' | null } | null {
  if (!code) return null;
  if (app) {
    if (code === 'connection_expired') return { words: W.lastExpired(app), action: 'settings' };
    if (code === 'not_connected') return { words: W.appNotConnected(app), action: 'settings' };
    return { words: W.lastFailed(app), action: 'retry' };
  }
  switch (code) {
    case 'gh_missing':
      return { words: computer ? W.ghMissingOn(computer) : W.lastMissing, action: 'settings' };
    case 'signed_out':
    // GitHub's 403 for a token without the notifications scope: signing in again fixes it (the settings' Sign in).
    case 'forbidden':
      return { words: W.lastSignedOut, action: 'settings' };
    case 'token_rejected':
      return { words: W.lastRejected, action: 'settings' };
    case 'rate_limited':
      return { words: W.ghWait(clockTime(gh?.state === 'rate_limited' ? gh.retry_at : null)), action: null };
    default:
      return { words: W.lastFailed('GitHub'), action: 'retry' };
  }
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_REPOS = 50;

/** What is wrong with the repos as typed (the server's own rule, inbox-super.ts `REPO_RE`, at most 50), or null. */
export function reposProblem(repos: readonly string[]): string | null {
  if (repos.some((repo) => !REPO.test(repo))) return W.repoForm;
  return repos.length > MAX_REPOS ? W.reposMany : null;
}
