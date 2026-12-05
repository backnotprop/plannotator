/**
 * Which messages the thread pane draws (drawnMessages.ts). What regresses if this fails: the Inbox's watch note to a
 * coordinator's agent (server inbox-coordinator-watch.ts) drawn in the person's coordinator chat, or the coordinator's
 * own words in a thread it coordinates no longer drawn.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { drawnMessages } from './drawnMessages';

const note = (kind: 'start' | 'tell' | 'watch', id: string) =>
  ({ id, thread_id: 'msg_chat', author: { kind: 'person' }, body: 'Needs the person: …', created_at: '2026-12-04T09:00:00Z', coordinator_note: { coordinator: 'coo_x', name: 'Release desk', host: 'claude-code', kind } }) as unknown as InboxMessageWire;

test("the coordinator watch's note is not drawn; a coordinator's start and tell are", () => {
  const messages = [note('start', 'msg_a'), note('tell', 'msg_b'), note('watch', 'msg_c')];
  const drawn = drawnMessages(messages, { launchOn: true, hidden: new Set() });
  expect(messages.filter(drawn).map((m) => m.id)).toEqual(['msg_a', 'msg_b']);
});
