import { expect, test } from 'bun:test';
import type { InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import { inboxListSections } from '@plannotator/core/inbox-list';
import type { ListModel } from '../../api';
import { refreshHeldDraft } from '../../held';
import { createInboxQueryClient } from '../client';
import { heldReplyDrafts } from '../queries/drafts';
import { applyDraftList, applyDraftReply, takeDraftRow, throughDraftChanges } from './draft';

const row = (thread_id: string, last_at: string, reply: string | null) => ({
  thread_id, last_at, resolved_at: null, section: reply ? 'new' : 'quiet', unread: false, reply_preview: reply,
  unsent: reply ? { reply_at: reply, picks: 0, comments: 0 } : null,
}) as InboxReplyDraftRow;

test('a draft moves only its own row, preserves the version base, decorations and pins, and clears back to Quiet', () => {
  const quiet = { ...row('a', '02', null), pinned_at: '01', machine: 'far' };
  const newer = row('b', '03', '06');
  const older = row('c', '01', '07');
  const list = { sections: inboxListSections([newer, quiet, older]), cursor: 9, pins: [quiet] } as unknown as ListModel;
  const patch = { ...row('a', '02', '08'), acted_at: '08', machine: 'far' };
  const next = applyDraftList(list, patch);
  const rows = next.sections.find((s) => s.id === 'new')!.threads;
  expect(rows.map((r) => r.thread_id)).toEqual(['b', 'a', 'c']);
  const shown = refreshHeldDraft(list.sections, next, patch, { threadId: 'a' })!;
  expect(shown.find((s) => s.id === 'new')).toBe(list.sections.find((s) => s.id === 'new')!);
  expect(shown.find((s) => s.id === 'quiet')!.threads[0]).toBe(rows[1]!);
  expect(rows[0]).toBe(newer);
  expect(rows[2]).toBe(older);
  expect(next.pins![0]).toMatchObject({ pinned_at: '01', acted_at: '08', unsent: patch.unsent });
  expect(list.pins![0]!.unsent).toBeNull();
  expect(next.cursor).toBe(9);
  const cleared = applyDraftList(next, quiet);
  expect(cleared.sections.find((s) => s.id === 'quiet')!.threads[0]!.thread_id).toBe('a');
  expect(cleared.pins![0]!.unsent).toBeNull();
});

test('same-cursor reads already in flight cannot undo a deletion or a newer draft, including a pick left behind', async () => {
  const client = createInboxQueryClient();
  const old = row('a', '01', '02');
  const second = row('b', '02', '03');
  const list = { sections: inboxListSections([old, second]), cursor: 7 } as ListModel;
  const pending = throughDraftChanges(client, async () => list, applyDraftList);
  const collection = throughDraftChanges(client, async () => ({ serverSession: 's', replies: [old, second], drafts: [] }), applyDraftReply);
  takeDraftRow(client, row('a', '01', '04'));
  takeDraftRow(client, row('a', '01', null));
  takeDraftRow(client, { ...row('b', '02', null), section: 'new', unsent: { reply_at: null, picks: 1, comments: 0 } });
  takeDraftRow(client, row('c', '00', '05'));
  expect((await pending).sections.find((s) => s.id === 'quiet')!.threads[0]!.unsent).toBeNull();
  expect((await collection).replies).toEqual(heldReplyDrafts(client));
  expect(heldReplyDrafts(client).map((r) => [r.thread_id, r.reply_preview])).toEqual([['c', '05'], ['b', null]]);
  client.clear();
});

test('a row a sent draft moves to Sent never waits for its delivery, and a live draft keeps the delivery the list read', () => {
  const asked = { ...row('a', '02', '08'), sent: null, delivery: null };
  const list = { sections: inboxListSections([asked]), cursor: 9 } as unknown as ListModel;
  const heard = { ...row('a', '02', null), section: 'sent', sent: { at: '09', checked_at: null, wakes: true }, delivery: { kind: 'reply', state: 'sending' } } as unknown as InboxReplyDraftRow;
  const sentRow = (held: ListModel) => held.sections.find((s) => s.id === 'sent')!.threads[0]!;
  const sent = applyDraftList(list, heard);
  expect(sentRow(sent)).toMatchObject({ sent: heard.sent, delivery: heard.delivery });
  const read = { ...sent, sections: sent.sections.map((s) => ({ ...s, threads: s.threads.map((r) => ({ ...r, delivery: { ...r.delivery, state: 'delivered' } })) })) } as ListModel;
  expect(sentRow(applyDraftList(read, heard)).delivery).toMatchObject({ state: 'delivered' });
});
