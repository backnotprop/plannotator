/**
 * The "to" list's ended sessions behind one line (endedFold.ts): three or more fold, one or two stay rows, and a
 * chosen ended session is never hidden in the fold (the chip names it; the person must see it ticked).
 */
import { expect, test } from 'bun:test';
import type { RecipientRow } from '../types';
import { endedFold } from './endedFold';

const row = (session: string, state: RecipientRow['state'], extra: Partial<RecipientRow> = {}): RecipientRow => ({ session, host: 'claude-code', label: session, short: session, state, ...extra });
const LIVE = [row('fern', 'live'), row('pi', 'live'), row('harbor-14', 'live')];
const ENDED = [row('harbor-1', 'ended'), row('harbor-2', 'ended'), row('harbor-3', 'ended')];
const ADD = row('opencode', 'live', { adds: true });
const ids = (rows: readonly RecipientRow[]) => rows.map((r) => r.session);

test('two ended sessions stay rows', () => {
  const fold = endedFold([...LIVE, ...ENDED.slice(0, 2), ADD], [], false);
  expect(fold.count).toBe(0);
  expect(ids(fold.rows)).toEqual(['fern', 'pi', 'harbor-14', 'harbor-1', 'harbor-2', 'opencode']);
});

test('three fold behind one line where the first stood; open, they come back after it', () => {
  const rows = [...LIVE, ...ENDED, ADD];
  const closed = endedFold(rows, ['harbor-14'], false);
  expect(closed.count).toBe(3);
  expect(ids(closed.rows)).toEqual(['fern', 'pi', 'harbor-14', 'opencode']);
  expect(closed.at).toBe(3);
  const open = endedFold(rows, ['harbor-14'], true);
  expect(ids(open.rows)).toEqual(ids(rows));
  expect(open.at).toBe(3);
});

test('a chosen ended session is never in the fold', () => {
  const fold = endedFold([...LIVE, ...ENDED, row('harbor-4', 'ended'), ADD], ['harbor-2'], false);
  expect(fold.count).toBe(3);
  expect(ids(fold.rows)).toContain('harbor-2');
  expect(ids(fold.rows)).not.toContain('harbor-1');
});
