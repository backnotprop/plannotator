/**
 * Which messages the thread pane draws (drawnMessages.ts). What regresses if this fails: the Inbox's watch note to a
 * coordinator's agent (server inbox-coordinator-watch.ts) drawn in the person's coordinator chat, or the coordinator's
 * own words in a thread it coordinates no longer drawn.
 */
import { expect, test } from 'bun:test';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { threadCopyCount, threadMarkdown } from '../copyMarkdown';
import { drawnMessages, withoutUndrawnNotes } from './drawnMessages';

const note = (kind: 'start' | 'tell' | 'watch', id: string) =>
  ({ id, thread_id: 'msg_chat', author: { kind: 'person' }, body: 'Needs the person: …', created_at: '2026-12-04T09:00:00Z', coordinator_note: { coordinator: 'coo_x', name: 'Release desk', host: 'claude-code', kind } }) as unknown as InboxMessageWire;

test("the pane's thread, Copy thread and its count leave the watch's note out, never copied as the person's", () => {
  const thread = { thread_id: 'msg_chat', subject: 'Desk', project: { name: 'ledger' }, messages: [note('tell', 'msg_b'), { ...note('watch', 'msg_c'), body: 'WATCH-NOTE-BODY' }] } as unknown as InboxThread;
  expect(withoutUndrawnNotes(thread).messages.map((m) => m.id)).toEqual(['msg_b']);
  expect(threadCopyCount(thread)).toBe(1);
  expect(threadMarkdown(thread)).not.toContain('WATCH-NOTE-BODY');
  expect(threadMarkdown(thread)).toContain('1 message');
  const plain = { ...thread, messages: [note('tell', 'msg_b')] };
  expect(withoutUndrawnNotes(plain)).toBe(plain);
});

test("the coordinator watch's note is not drawn; a coordinator's start and tell are", () => {
  const messages = [note('start', 'msg_a'), note('tell', 'msg_b'), note('watch', 'msg_c')];
  const drawn = drawnMessages(messages, { launchOn: true, hidden: new Set() });
  expect(messages.filter(drawn).map((m) => m.id)).toEqual(['msg_a', 'msg_b']);
});
