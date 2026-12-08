/**
 * The poll and dry-run answers as the window reads them. Copied from packages/server/inbox-super.ts
 * (`InboxSuperPollResult`, `InboxSuperDryRunResult`), which keeps them only in the server file; keep the two in step.
 */
import type { InboxSuperGitHubStatus } from '@plannotator/core/inbox-types';

/** `POST /api/inbox/super/:id/poll`. Throttled (GitHub's poll interval not over yet): `polled: false` with `retry_at`. */
export interface SuperPollResult {
  polled: boolean;
  queued: number;
  deduped: number;
  not_modified: boolean;
  error: string | null;
  error_code: string | null;
  retry_at?: string | null;
}

/** One matched notification in a dry run (newest first, at most 10). */
export interface SuperDryRunSample {
  key: string;
  title: string;
  reason: string;
  url?: string;
  repo?: string;
  at: string;
}

/** `POST /api/inbox/super/:id/test` with `{ dry_run: true }`: reads GitHub with the saved filters and writes nothing. */
export interface SuperDryRunResult {
  dry_run: true;
  github: InboxSuperGitHubStatus;
  total_fetched: number;
  matched: number;
  sample: SuperDryRunSample[];
  error: string | null;
  error_code: string | null;
}
