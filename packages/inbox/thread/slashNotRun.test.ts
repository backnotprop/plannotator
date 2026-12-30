import { expect, test } from 'bun:test';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { withSlashNotRun } from './slashNotRun';

const delivery = { state: 'delivered', host: 'claude-code', session: 's1', at: '2026-12-23T10:00:00Z' };
const thread = (body: string, host = 'claude-code') => ({ thread_id: 't', messages: [{ id: 'm', author: { kind: 'person' }, body, delivery: { ...delivery, host } }] }) as unknown as InboxThread;
const said = (t: InboxThread, marks: string[], on = true) => withSlashNotRun(t, { id: 'ibx_studio', marks }, on).messages[0]!.delivery!.slash;

// Catches: a `/name` sent to a linked computer too old to run it reading as a plain delivery.
test('a thread on an older linked computer says the command did not run', () => {
  expect(said(thread('/greet one'), [])).toEqual({ name: 'greet', ran: false });
  expect(said(thread('/greet one'), ['slash-commands'])).toBeUndefined();
  expect(said(thread('/greet one'), [], false)).toBeUndefined();
  expect(said(thread('/ship'), [])).toBeUndefined();
  expect(said(thread('Use /greet'), [])).toBeUndefined();
  expect(said(thread('/greet one', 'codex'), [])).toBeUndefined();
});
