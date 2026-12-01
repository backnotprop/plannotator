import { behindCount, behindOrder, type BehindVerdict } from '../../shared/inbox/behind';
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
  /** "Nudge on its own" is on (one switch for every linked computer). Absent from an Inbox without it: off. */
  auto?: boolean;
}

export type BehindPressAnswer = BehindAnswer & { nudged: string[]; skipped: string[] };

/** Each linked computer's name as its rows last gave it (a press's answer from there carries no name). */
const names = new Map<string, string>();

/** A far row's thread is that computer's, so opening it and pressing on it go there. */
function remember(answer: BehindAnswer): BehindAnswer {
  for (const row of Array.isArray(answer?.rows) ? answer.rows : []) {
    if (!row || typeof row.machine !== 'string' || !row.machine) continue;
    rememberMachine([row.id], row.machine);
    if (row.machine_name) names.set(row.machine, row.machine_name);
  }
  return answer;
}

const list = () => apiGet<BehindAnswer>(inboxUrl('/behind', 'machines=1')).then(remember);

/**
 * The list with each pressed linked computer's rows taken from that computer's own answer to the press, which is read
 * after the press there (a merged read may still hold its rows from before). Only that computer's threads are taken
 * from it, and the count is the rule's count over the result.
 */
export function withPressAnswers(base: BehindAnswer, answers: readonly { machine: string; rows: readonly BehindRow[] }[]): BehindAnswer {
  if (answers.length === 0) return base;
  const pressed = new Set(answers.map((a) => a.machine));
  const rows = base.rows.filter((r) => !(r.machine && pressed.has(r.machine)));
  const seen = new Set(rows.map((r) => r.id));
  for (const { machine, rows: theirs } of answers) {
    for (const r of theirs) {
      if (!r || seen.has(r.id) || machineOf(r.id) !== machine) continue;
      seen.add(r.id);
      rows.push({ ...r, machine, machine_name: names.get(machine) ?? base.rows.find((b) => b.machine === machine)?.machine_name });
    }
  }
  rows.sort(behindOrder);
  return { count: behindCount(rows, base.auto === true), rows, ...(base.auto === undefined ? {} : { auto: base.auto }) };
}

/**
 * A press, sent to each thread's own computer (a linked computer's through the forward, which sends it now or not at
 * all), and the merged list read again. A computer that could not take it nudged nothing: its threads count as skipped,
 * and the list read after it shows what is true (a computer away lists nothing). Throws only when every part failed.
 */
async function press(threads: readonly string[], idempotency_key: string, resume: boolean, auto = false): Promise<BehindPressAnswer> {
  const by = new Map<string | null, string[]>();
  for (const id of threads) {
    const machine = machineOf(id);
    by.set(machine, [...(by.get(machine) ?? []), id]);
  }
  const parts = await Promise.allSettled(
    [...by].map(([machine, ids]) => apiPost<BehindPressAnswer>(inboxUrl('/behind/nudge', undefined, machine), { threads: ids, idempotency_key, ...(resume ? { resume: true } : {}), ...(auto ? { auto: true } : {}) }).then((answer) => ({ machine, ids, answer }))),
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
  // One computer's answer lists only its own rows: the merged list is read again for every row and the count, and each
  // pressed linked computer's rows come from its own answer (read there after the press).
  const answered = parts.flatMap((part) => (part.status === 'fulfilled' && Array.isArray(part.value.answer?.rows) ? [part.value] : []));
  const far = answered.flatMap(({ machine, answer }) => (machine ? [{ machine, rows: answer.rows }] : []));
  const merged = await list().catch(() => null);
  const own = answered.find((a) => !a.machine)?.answer;
  const rows = withPressAnswers(merged ?? { count: own?.count ?? 0, rows: own?.rows ?? [], ...(typeof own?.auto === 'boolean' ? { auto: own.auto } : {}) }, far);
  return { ...rows, nudged, skipped };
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
  /**
   * The switch turning on presses a linked computer's rows (`auto: true`): that computer sends only to a row that offers
   * Nudge now (never a 3× one this list may show stale), passes over one waiting on the person, and the note is an
   * automatic one, which never starts a stopped session.
   */
  nudgeOnItsOwn: (threads: readonly string[], idempotency_key: string) => press(threads, idempotency_key, false, true),
  /**
   * "Nudge on its own" (inbox-behind-auto.ts), saved as the Inbox's other switches are. Turning it on nudges this
   * computer's threads as it saves; every linked computer takes the switch and nudges its own. Throws when not saved.
   */
  setAuto: async (on: boolean): Promise<boolean> => {
    const saved = await apiPost<{ behind_nudge?: { on?: unknown } }>(inboxUrl('/settings'), { behind_nudge: { on } });
    if (saved?.behind_nudge?.on !== on) throw new Error('not saved');
    return on;
  },
  /** What is saved now (the settings read's `behind_nudge`), or null when it cannot be read. */
  readAuto: async (): Promise<boolean | null> => {
    const read = await apiGet<{ behind_nudge?: { on?: unknown } }>(inboxUrl('/settings')).catch(() => null);
    return typeof read?.behind_nudge?.on === 'boolean' ? read.behind_nudge.on : null;
  },
};
