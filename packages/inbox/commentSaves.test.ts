/**
 * The comment writes a Send waits for (commentSaves.ts). What regresses: a
 * Send that stops waiting while a comment saved during its wait is still on
 * its way (the reply goes without it); a write that ended before the Send
 * was pressed counted as the Send's; a failed save that the person saved
 * again still stopping the Send; a comment removed or sent during the wait
 * still named by the reply; a comment on a spreadsheet's cells that a linked
 * computer too old for spreadsheets refuses, said as the refusal of a
 * download instead of in plain words.
 */
import { expect, test } from 'bun:test';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxApiError } from './apiError';
import { annotationBody, failedCommentWrite, SHEET_COMMENT_TOO_OLD, trackCommentWrite, watchCommentWrites, withCommentWrites } from './commentSaves';

const record = (id: string, change: Partial<InboxAnnotationRecord> = {}): InboxAnnotationRecord => ({
  id,
  project_id: 'prj_1',
  thread_id: 'msg_thread',
  message_id: 'msg_thread',
  attachment_id: '',
  path: 'msg_thread',
  version: 'current',
  message: { at: '2026-11-12T10:00:00.000Z' },
  annotation: { id, type: 'COMMENT', text: id },
  created_at: '2026-11-12T10:00:00.000Z',
  updated_at: '2026-11-12T10:00:00.000Z',
  removed_at: null,
  sent_reply_id: null,
  ...change,
});

/** A write the test answers when it likes. */
function held<T>() {
  let answer: (value: T) => void = () => {};
  let refuse: (cause: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  return { promise, answer, refuse };
}

test('settling waits for every write on its way, one started during the wait too, and answers each in the order they ended', async () => {
  const before = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(before.promise, { on: 'msg_thread' });
  before.answer({ annotation: record('c0') });
  await before.promise;
  await Promise.resolve();

  const first = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(first.promise, { on: 'msg_thread', id: 'c1' });
  const watch = watchCommentWrites();
  let done = false;
  const settled = watch.settled().then((writes) => {
    done = true;
    return writes;
  });
  const second = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(second.promise, { on: 'msg_thread', id: 'c2' });
  first.answer({ annotation: record('c1') });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The first answered, the second is still on its way: the wait goes on.
  expect(done).toBe(false);
  second.answer({ annotation: record('c2') });
  const writes = await settled;
  watch.stop();
  // c0 ended before the watch: not this Send's.
  expect(writes.map((w) => (w.kind === 'answered' ? w.record.id : 'failed'))).toEqual(['c1', 'c2']);
});

test('a refused write is reported for its thread only, and not once the same comment saved after it', async () => {
  const watch = watchCommentWrites();
  const refused = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(refused.promise, { on: 'msg_thread', id: 'c3' }).catch(() => {});
  refused.refuse(new TypeError('Failed to fetch'));
  const elsewhere = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(elsewhere.promise, { on: 'msg_other', id: 'c9' }).catch(() => {});
  elsewhere.refuse(new TypeError('Failed to fetch'));
  const writes = await watch.settled();
  const ours = new Set(['msg_thread']);
  expect(failedCommentWrite(writes, ours)).toMatchObject({ kind: 'failed', on: 'msg_thread', id: 'c3', remove: false });

  const again = held<{ annotation: InboxAnnotationRecord }>();
  void trackCommentWrite(again.promise, { on: 'msg_thread', id: 'c3' });
  again.answer({ annotation: record('c3') });
  expect(failedCommentWrite(await watch.settled(), ours)).toBeNull();
  watch.stop();
});

test("the Send's list takes what the writes answered: a new comment, an edit, a removal; another thread's comment stays out", () => {
  const pressed = [record('c1'), record('c2')];
  const merged = withCommentWrites(
    pressed,
    [
      { kind: 'answered', record: record('c3') },
      { kind: 'answered', record: record('c1', { annotation: { id: 'c1', type: 'COMMENT', text: 'edited' }, updated_at: '2026-11-12T10:05:00.000Z' }) },
      { kind: 'answered', record: record('c2', { removed_at: '2026-11-12T10:06:00.000Z' }) },
      { kind: 'answered', record: record('c8', { thread_id: 'msg_other' }) },
    ],
    'msg_thread',
  );
  expect(merged.map((r) => [r.id, r.annotation.text])).toEqual([
    ['c1', 'edited'],
    ['c3', 'c3'],
  ]);
});

test('a successful response that dropped a diagram anchor stays a failed comment write', async () => {
  const anchor = { v: 1, family: 'plannotator-diagram', kind: 'node', id: 'queue', label: 'Queue', sourceLine: null, point: { kind: 'panel', x: .5, y: .5 } };
  const annotation = { text: 'Draft words', diagramAnchor: anchor };
  const watch = watchCommentWrites();
  try {
    const old = record('c1', { annotation: { id: 'c1', type: 'COMMENT', text: annotation.text } });
    await expect(trackCommentWrite(Promise.resolve({ annotation: old }), { id: 'c1', on: 'file', annotation })).rejects.toThrow('confirm');
    expect(await watch.settled()).toContainEqual({ kind: 'failed', remove: false, on: 'file', id: 'c1' });
    const current = { ...old, annotation };
    expect(await trackCommentWrite(Promise.resolve({ annotation: current }), { id: 'c1', on: 'file', annotation })).toEqual({ annotation: current });
  } finally { watch.stop(); }
});

test('only native pins use the fail-closed envelope and report a download-only or legacy receiver', async () => {
  const plain = { diagramAnchor: { family: 'mermaid' } };
  expect(annotationBody(plain)).toEqual({ annotation: plain });
  const pin = { diagramAnchor: { v: 1, family: 'plannotator-diagram', kind: 'node', id: 'a', label: 'A', point: { kind: 'panel', x: .5, y: .5 } } };
  expect(annotationBody(pin)).toEqual({ diagram_annotation: pin });
  for (const refusal of [
    new InboxApiError(422, 'annotation_not_allowed', 'Download only', 'attachment_id'),
    new InboxApiError(422, 'validation_error', 'An annotation object is required', 'annotation'),
  ]) {
    await expect(trackCommentWrite(Promise.reject(refusal), { on: 'file', annotation: pin })).rejects.toMatchObject({ name: 'NotSupportedError' });
    await expect(trackCommentWrite(Promise.reject(refusal), { on: 'file', annotation: plain })).rejects.toBe(refusal);
  }
  const invalid = new InboxApiError(422, 'validation_error', 'The pin is invalid', 'diagram_annotation');
  await expect(trackCommentWrite(Promise.reject(invalid), { on: 'file', annotation: pin })).rejects.toBe(invalid);
});

test('a computer too old for spreadsheets refuses a cell comment in plain words; other refusals stay as they are', async () => {
  const sheet = { text: 'Exclude Acme', sheetAnchor: { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000' } };
  // What an older store answers: the workbook is a download there.
  const old = new InboxApiError(422, 'annotation_not_allowed', 'annotation: revenue.xlsx is offered as a download; it takes no annotations.', 'attachment_id');
  await expect(trackCommentWrite(Promise.reject(old), { on: 'att_1', annotation: sheet })).rejects.toMatchObject({ code: 'annotation_not_allowed', message: SHEET_COMMENT_TOO_OLD });
  expect(SHEET_COMMENT_TOO_OLD).toBe("That computer's Inbox is too old to take comments on spreadsheets. Update Plannotator there.");
  // The same refusal of a comment that is not on cells, and any other refusal of a cell comment, pass through.
  await expect(trackCommentWrite(Promise.reject(old), { on: 'att_1', annotation: { text: 'x' } })).rejects.toBe(old);
  const invalid = new InboxApiError(422, 'validation_error', 'annotation.sheetAnchor: not a sheet anchor.', 'annotation');
  await expect(trackCommentWrite(Promise.reject(invalid), { on: 'att_1', annotation: sheet })).rejects.toBe(invalid);
});
