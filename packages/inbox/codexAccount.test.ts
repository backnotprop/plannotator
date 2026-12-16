/** Settings → Agents' Codex account line (codexAccount.ts): what the row says for each account the Inbox reads. */
import { expect, test } from 'bun:test';
import { codexAccountLine, openCodeUsageLine } from './codexAccount';

const now = new Date('2026-11-09T10:00:00');

test('a ChatGPT plan with its limits used; a limit at 90% or more says when it resets', () => {
  expect(codexAccountLine({ state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [{ used_percent: 21, window_mins: 300, resets_at: null }, { used_percent: 40, window_mins: 10080, resets_at: null }] }, now)).toEqual({
    value: 'ChatGPT Plus',
    limits: '5h 21% used · week 40% used',
    signIn: false,
  });
  const near = codexAccountLine({ state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Pro', limits: [{ used_percent: 93, window_mins: 300, resets_at: '2026-11-09T14:20:00' }] }, now)!;
  expect(near.limits).toMatch(/^5h 93% used · 5h resets \S/);
  expect(codexAccountLine({ state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: null }, now)).toEqual({ value: 'ChatGPT Plus', limits: null, signIn: false });
});

test('an API key, another provider, signed out, and nothing to show', () => {
  expect(codexAccountLine({ state: 'signed_in', kind: 'api_key', plan: null, limits: null })).toEqual({ value: 'API key', limits: null, signIn: false });
  expect(codexAccountLine({ state: 'signed_in', kind: 'other', plan: null, limits: null })).toEqual({ value: 'Signed in', limits: null, signIn: false });
  expect(codexAccountLine({ state: 'signed_out' })).toEqual({ value: 'Not signed in', limits: null, signIn: true });
  expect(codexAccountLine({ state: 'missing' })).toBeNull();
  expect(codexAccountLine({ state: 'unknown' })).toBeNull();
  expect(codexAccountLine(null)).toBeNull();
});

test("OpenCode Go's three windows used; one Go refuses now, or at 90% or more, says when it resets", () => {
  const read_at = '2026-11-09T10:00:00.000Z';
  expect(
    openCodeUsageLine({ state: 'signed_in', go: true, budgets: [], read_at, limits: [{ window: '5h', used_percent: 8, limited: false, resets_at: null }, { window: 'week', used_percent: 30, limited: false, resets_at: null }, { window: 'month', used_percent: 41, limited: false, resets_at: null }] }, now),
  ).toEqual({ value: 'OpenCode Go', limits: '5h 8% used · week 30% used · month 41% used' });
  // Refused below 90% (Go's 5-hour cap is a share of the month): still says when it comes back.
  const refused = openCodeUsageLine({ state: 'signed_in', go: true, budgets: [], read_at, limits: [{ window: '5h', used_percent: 60, limited: true, resets_at: '2026-11-09T14:20:00' }] }, now)!;
  expect(refused.limits).toMatch(/^5h 60% used · 5h resets \S/);
});

test('OpenCode: a Console login without Go says so; no Console login, no OpenCode or no answer shows no row', () => {
  const payAsYouGo = { state: 'signed_in' as const, go: false, read_at: '2026-11-09T10:00:00.000Z', limits: [] };
  expect(openCodeUsageLine({ ...payAsYouGo, budgets: [] })).toEqual({ value: 'OpenCode Console', limits: 'Pay as you go, no limit set' });
  expect(openCodeUsageLine({ ...payAsYouGo, budgets: [{ shared: true, covers: null, per_model: false, limit: 50, spent: 32, resets_at: null }] })).toEqual({ value: 'OpenCode Console', limits: 'Workspace budget $32 of $50' });
  expect(openCodeUsageLine({ state: 'signed_out' })).toBeNull();
  expect(openCodeUsageLine({ state: 'missing' })).toBeNull();
  expect(openCodeUsageLine({ state: 'unknown' })).toBeNull();
  expect(openCodeUsageLine(null)).toBeNull();
});
