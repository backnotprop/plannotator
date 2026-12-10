/**
 * The poll and dry-run answers as the window reads them: core's shapes (`packages/core/inbox-super-types.ts`),
 * which the server's routes answer with, so the window never keeps its own copy.
 */
import type { InboxSuperDryRunResult, InboxSuperPollResult } from '@plannotator/core/inbox-types';

/** `POST /api/inbox/super/:id/poll`. Throttled (GitHub's poll interval not over yet): `polled: false` with `retry_at`. */
export type SuperPollResult = InboxSuperPollResult;

/** `POST /api/inbox/super/:id/test` with `{ dry_run: true }` (and `/super/try`): reads with the filters and writes nothing. */
export type SuperDryRunResult = InboxSuperDryRunResult;
