import type { BehindVerdict } from '../../shared/inbox/behind';
import { apiGet, apiPost } from '../api';
import { inboxUrl } from '../inboxUrl';

/** One row of Fallen behind (packages/server/inbox-behind.ts `InboxBehindRow`). */
export type BehindRow = BehindVerdict;

export interface BehindAnswer {
  count: number;
  rows: BehindRow[];
}

/**
 * Fallen behind's routes (owner-approved 2026-11-30, design M1): the list with the pill's count, and Nudge (Resume too:
 * the same note to a session that ended), which the server checks again for each thread (one no longer behind is skipped).
 */
export const behindApi = {
  list: () => apiGet<BehindAnswer>(inboxUrl('/behind')),
  nudge: (threads: readonly string[], idempotency_key: string) =>
    apiPost<BehindAnswer & { nudged: string[]; skipped: string[] }>(inboxUrl('/behind/nudge'), { threads: [...threads], idempotency_key }),
};
