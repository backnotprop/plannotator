/**
 * Which computer a passed-up question's thread is on. What this catches: an answer pressed here going to the
 * coordinator's computer when its agent was started on another one, or away from this one when it was started here.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { resetMachineRoutes, setSelfMachine } from '../inboxUrl';
import { passedUpOf } from './passedUpItems';

const HERE = 'ibx_01JZSTVD10000000000000000A';
const MINI = 'ibx_01JZSTVD10000000000000000B';
const STUDIO = 'ibx_01JZSTVD10000000000000000C';
const at = '2026-12-15T12:00:00.000Z';

afterEach(() => resetMachineRoutes());

const held = (coordinator: string | undefined, entry: string | undefined) =>
  passedUpOf({
    id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: null, created_at: at, ...(coordinator ? { machine: coordinator } : {}),
    managed: [{ thread_id: 'msg_worker', how: 'started', from_message_id: null, added_at: at, ...(entry ? { machine: entry } : {}), passed_up: [{ id: 'msg_q/q-1', kind: 'question', prompt: 'Which?', at }] }],
  } as InboxCoordinator)[0]!.machine;

test('a question goes to the computer its thread is on, wherever its coordinator is', () => {
  setSelfMachine(HERE);
  expect(held(undefined, undefined)).toBeNull();
  expect(held(undefined, MINI)).toBe(MINI);
  expect(held(STUDIO, undefined)).toBe(STUDIO);
  expect(held(STUDIO, MINI)).toBe(MINI);
  expect(held(STUDIO, HERE)).toBeNull();
});
