import { expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { rowWriters } from './rowWriters';

const row = (more: Partial<InboxListRow>) => ({ thread_id: 't', subject: 'Raise the rate limit', thread_name: 'Rate limits', author: { kind: 'agent', host: 'claude-code', session: 'a', name: null }, ...more }) as InboxListRow;
const two = [{ host: 'claude-code', session: 'a' }, { host: 'codex', session: 'b' }];

test("a row says its writers only when that adds something, the last to write first", () => {
  expect(rowWriters(row({}), 'harbor', {})).toBeNull();
  for (const said of ['Rate limits', 'harbor', 'Claude Code', 'Raise the rate…']) expect(rowWriters(row({}), 'harbor', { a: said })).toBeNull();
  expect(rowWriters(row({}), 'harbor', { a: 'harbor-ops' })).toBe('harbor-ops');
  expect(rowWriters(row({ participants: two, last_agent: { host: 'codex', session: 'b' } }), 'harbor', { a: 'harbor-ops' })).toBe('Codex, harbor-ops');
  expect(rowWriters(row({ participants: [two[0]!, { host: 'claude-code', session: 'c' }] }), 'harbor', {})).toBeNull();
  // An older linked Inbox sends no session for the last writer.
  expect(rowWriters(row({ participants: two, last_agent: { host: 'codex' } }), 'harbor', { a: 'harbor-ops' })).toBe('Codex, harbor-ops');
  expect(rowWriters(row({ participants: [two[0]!, { host: 'claude-code', session: 'c' }], last_agent: { host: 'claude-code' } }), 'harbor', { a: 'one', c: 'three' })).toBe('one, three');
  const four = ['a', 'b', 'c', 'd'].map((session) => ({ host: 'claude-code', session }));
  expect(rowWriters(row({ participants: four }), 'harbor', { a: 'one', b: 'two', c: 'three', d: 'four' })).toBe('one, two +2');
});
