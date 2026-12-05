/**
 * The parity ledger's clock (docs/agent-guides/mobile.md): a decision left
 * `undecided`, or a debt the app `owed`, must not stay older than DEBT_DAYS.
 *
 *   bun scripts/mobile/parity-debts.ts
 *
 * A local check, run by hand: no CI job runs it, and it is a script, not a
 * test file, so no `bun test` runs it. An old row never turns a CI run, the
 * Inbox's checks, main's full run or a release red. It prints the rows past
 * DEBT_DAYS, grouped by what is owed and since when, and exits 1 when there
 * are any. It imports nothing, so it runs with no install.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEBT_DAYS = 14;

type Dated = { id: string; mobile: string; since?: string; ios?: { state: string; owed_since?: string }; android?: { state: string; owed_since?: string } };

const DAY = 86_400_000;

/**
 * Every decision or debt older than DEBT_DAYS at `now`, grouped: one heading per kind and date
 * ("undecided since 2026-11-19", "ios owed since 2026-11-01"), with its row ids. Empty: nothing is past the clock.
 */
export function debtGroups(rows: readonly Dated[], now: Date): { heading: string; ids: string[] }[] {
  const old = (date: string | undefined) => {
    const at = date ? Date.parse(date) : Number.NaN;
    return !Number.isNaN(at) && now.getTime() - at > DEBT_DAYS * DAY;
  };
  const groups = new Map<string, string[]>();
  const add = (heading: string, id: string) => groups.set(heading, [...(groups.get(heading) ?? []), id]);
  for (const row of rows) {
    if (row.mobile === 'undecided' && old(row.since)) add(`undecided since ${row.since}`, row.id);
    for (const [client, state] of [['ios', row.ios], ['android', row.android]] as const) {
      if (state?.state === 'owed' && old(state.owed_since)) add(`${client} owed since ${state.owed_since}`, row.id);
    }
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([heading, ids]) => ({ heading, ids }));
}

if (import.meta.main) {
  const ledger = JSON.parse(readFileSync(join(import.meta.dir, '../../apps/mobile/contract/parity/ledger.json'), 'utf8')) as { rows: Dated[] };
  const groups = debtGroups(ledger.rows, new Date());
  if (groups.length) {
    const total = groups.reduce((n, g) => n + g.ids.length, 0);
    const lines = [`${total} row(s) in apps/mobile/contract/parity/ledger.json past ${DEBT_DAYS} days.`,
      'An undecided row: the owner decides it (v1, rethink, later or never). An owed debt: build it, or decide again.'];
    for (const g of groups) lines.push('', `${g.heading} (${g.ids.length}):`, ...g.ids.map((id) => `  ${id}`));
    console.error(lines.join('\n'));
    process.exit(1);
  }
  console.log(`ledger: no decision or debt older than ${DEBT_DAYS} days`);
}
