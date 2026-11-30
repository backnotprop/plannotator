import type { BehindVerdict } from '../../shared/inbox/behind';
import { apiGet, apiPost } from '../api';
import { inboxUrl } from '../inboxUrl';

/** One row of Fallen behind (packages/server/inbox-behind.ts `InboxBehindRow`). */
export type BehindRow = BehindVerdict;

export interface BehindAnswer {
  count: number;
  rows: BehindRow[];
}

export type BehindPressAnswer = BehindAnswer & { nudged: string[]; skipped: string[] };

/**
 * Fallen behind's routes (owner-approved 2026-11-30, design M1): the list with the pill's count, Nudge (one row or
 * Nudge all), and one row's Resume (the same note to a session that ended, which starts it again). The server checks
 * each thread again; a Nudge never reaches a session that ended since the list was read (skipped).
 */
export const behindApi = {
  list: () => apiGet<BehindAnswer>(inboxUrl('/behind')),
  nudge: (threads: readonly string[], idempotency_key: string) => apiPost<BehindPressAnswer>(inboxUrl('/behind/nudge'), { threads: [...threads], idempotency_key }),
  resume: (thread: string, idempotency_key: string) => apiPost<BehindPressAnswer>(inboxUrl('/behind/nudge'), { threads: [thread], idempotency_key, resume: true }),
};
