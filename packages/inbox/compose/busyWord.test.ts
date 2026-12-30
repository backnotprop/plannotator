/**
 * The words a live session's state is named by outside the Agents list: the To picker, the phone's To sheet, Send to
 * another session and search (`busyWord`, compose/model.ts).
 * The failure these guard (review M3): a host that reports no turns (`busy` null: Codex, Qwen Code, T3 Code,
 * Antigravity) named "Idle" anywhere, which claims what nobody said. Pure.
 */
import { expect, test } from 'bun:test';
import { busyWord } from './model';

test('working while busy, idle when its host said it is not, nothing when its host says nothing', () => {
  expect([busyWord({ busy: true }), busyWord({ busy: false }), busyWord({ busy: null })]).toEqual(['Working', 'Idle', null]);
});

test('a session with its Inbox turned off says so in the To picker whatever its turn', () => {
  expect([busyWord({ busy: true, inbox_off: true }), busyWord({ busy: false, inbox_off: true })]).toEqual(['Inbox off', 'Inbox off']);
});
