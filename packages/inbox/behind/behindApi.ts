import type { BehindVerdict } from '../../shared/inbox/behind';
import { apiGet, apiPost } from '../api';
import { inboxUrl, machineOf, rememberMachine } from '../inboxUrl';

/**
 * One row of Fallen behind (packages/server/inbox-behind.ts `InboxBehindRow`); a linked computer's names it
 * (`machine`, its id, and `machine_name`; inbox-behind-merged.ts).
 */
export type BehindRow = BehindVerdict & { machine?: string; machine_name?: string };

export interface BehindAnswer {
  count: number;
  rows: BehindRow[];
}

export type BehindPressAnswer = BehindAnswer & { nudged: string[]; skipped: string[] };

/** A far row's thread is that computer's, so opening it and pressing on it go there. */
function remember(answer: BehindAnswer): BehindAnswer {
  for (const row of Array.isArray(answer?.rows) ? answer.rows : []) if (row && typeof row.machine === 'string' && row.machine) rememberMachine([row.id], row.machine);
  return answer;
}

const list = () => apiGet<BehindAnswer>(inboxUrl('/behind', 'machines=1')).then(remember);

/**
 * A press, sent to each thread's own computer (a linked computer's through the forward, which sends it now or not at
 * all), and the merged list read again. A computer that could not take it nudged nothing: its threads count as skipped,
 * and the list read after it shows what is true (a computer away lists nothing). Throws only when every part failed.
 */
async function press(threads: readonly string[], idempotency_key: string, resume: boolean): Promise<BehindPressAnswer> {
  const by = new Map<string | null, string[]>();
  for (const id of threads) {
    const machine = machineOf(id);
    by.set(machine, [...(by.get(machine) ?? []), id]);
  }
  const parts = await Promise.allSettled(
    [...by].map(([machine, ids]) => apiPost<BehindPressAnswer>(inboxUrl('/behind/nudge', undefined, machine), { threads: ids, idempotency_key, ...(resume ? { resume: true } : {}) }).then((answer) => ({ ids, answer }))),
  );
  if (parts.every((part) => part.status === 'rejected')) throw (parts[0] as PromiseRejectedResult).reason;
  const nudged: string[] = [];
  const skipped: string[] = [];
  parts.forEach((part, i) => {
    if (part.status === 'fulfilled') {
      nudged.push(...(Array.isArray(part.value.answer?.nudged) ? part.value.answer.nudged : []));
      skipped.push(...(Array.isArray(part.value.answer?.skipped) ? part.value.answer.skipped : []));
    } else skipped.push(...[...by.values()][i]!);
  });
  // One computer's answer lists only its own rows: the merged list is read again for every row and the count.
  // Unread, each computer's own answer stands for its rows.
  const merged = await list().catch(() => null);
  const answered = parts.flatMap((part) => (part.status === 'fulfilled' && Array.isArray(part.value.answer?.rows) ? [part.value.answer] : []));
  const rows = merged ?? { count: answered.reduce((n, a) => n + (a.count ?? 0), 0), rows: answered.flatMap((a) => a.rows) };
  return { count: rows.count, rows: rows.rows, nudged, skipped };
}

/**
 * Fallen behind's routes (owner-approved 2026-11-30, design M1): the list with the pill's count over every linked
 * computer's threads, Nudge (one row or Nudge all), and one row's Resume (the same note to a session that ended, which
 * starts it again). The computer that holds the thread checks it again; a Nudge never reaches a session that ended
 * since the list was read (skipped).
 */
export const behindApi = {
  list,
  nudge: (threads: readonly string[], idempotency_key: string) => press(threads, idempotency_key, false),
  resume: (thread: string, idempotency_key: string) => press([thread], idempotency_key, true),
};
