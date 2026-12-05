/**
 * The parity ledger's clock (scripts/mobile/parity-debts.ts,
 * docs/agent-guides/mobile.md), a local check run by hand. This file checks
 * the rule on fixed dates only, never the real ledger: no CI job and no
 * `bun test` reads the ledger's own dates, so an old row never turns a run
 * red (scripts/ci-affected-map.test.ts holds this).
 *
 * What can regress: the clock passing an old decision or debt, or failing a
 * fresh one; the contract's own ledger rules (what check.ts and CI run)
 * starting to fail a row for its age.
 */
import { describe, expect, test } from 'bun:test';
import { debtGroups } from '../scripts/mobile/parity-debts';
import { parityProblems, type Ledger } from '../scripts/mobile/parity';

describe('the clock', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  test('an undecided row or a debt fails after 14 days, not before, grouped by kind and date', () => {
    expect(debtGroups([
      { id: 'fresh', mobile: 'undecided', since: '2026-11-20' },
      { id: 'old', mobile: 'undecided', since: '2026-11-10' },
      { id: 'old2', mobile: 'undecided', since: '2026-11-10' },
      { id: 'debt', mobile: 'v1', ios: { state: 'owed', owed_since: '2026-11-01' } },
      { id: 'newdebt', mobile: 'v1', ios: { state: 'owed', owed_since: '2026-11-25' } },
    ], now)).toEqual([
      { heading: 'ios owed since 2026-11-01', ids: ['debt'] },
      { heading: 'undecided since 2026-11-10', ids: ['old', 'old2'] },
    ]);
  });

  test('the ledger rules CI runs pass an over-age row; only the local clock fails it', () => {
    const ledger: Ledger = { rows: [
      { id: 'old', title: 't', surface: ['door:GET a'], flows: [], mobile: 'undecided', why: '', since: '2026-11-10', ios: { state: 'not-started' } },
      { id: 'debt', title: 't', surface: ['door:GET b'], flows: [], mobile: 'v1', why: '', ios: { state: 'owed', owed_since: '2026-11-01' } },
    ] };
    expect(parityProblems(ledger, ['door:GET a', 'door:GET b'], [])).toEqual([]);
    expect(debtGroups(ledger.rows, now).flatMap((g) => g.ids).sort()).toEqual(['debt', 'old']);
  });
});
