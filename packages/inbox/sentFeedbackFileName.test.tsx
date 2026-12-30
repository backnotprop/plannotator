/**
 * A sent reply's comments on files say each file's name once (the owner: "we give redundant or at least display
 * redundancy"): one comment on a whole file is one row that names the file, with no "On <name> · 1 comment" over it;
 * several comments on a file sit under one heading naming it, and the rows do not say the name again; a comment on a
 * place in the file keeps what it is on; the name still opens the file; the group still carries the file's name.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxMessageWire } from '@plannotator/core/inbox-types';
import { commentGroups, type SentRowJump } from './thread/sentFeedbackRows';

const hasDom = typeof document !== 'undefined';
const { SentFeedbackRows } = (hasDom ? await import('./parts/SentFeedback/SentFeedback') : {}) as typeof import('./parts/SentFeedback/SentFeedback');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const AT = '2026-12-07T10:53:00.000Z';
const AGENT = { id: 'msg_b', thread_id: 'msg_b', project_id: 'p', reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 's1', name: 'Claude Code' }, subject: 'Checkout', body: 'Here are the files.', created_at: AT, resolved_at: null, idempotency_key: null } as unknown as InboxMessageWire;
const FILES = [
  { id: 'att_wide', name: 'checkout-wide.png', kind: 'image' as const },
  { id: 'att_phone', name: 'checkout-phone.png', kind: 'image' as const },
  { id: 'att_plan', name: 'plan.md', kind: 'markdown' as const },
];
const onFile = (id: string, attachmentId: string, annotation: Record<string, unknown>): InboxAnnotationRecord =>
  ({ id, project_id: 'p', thread_id: 'msg_b', message_id: 'msg_b', attachment_id: attachmentId, path: `/work/harbor/${attachmentId}`, version: 'current', annotation: { id, ...annotation }, created_at: `${AT}#${id}`, updated_at: AT, removed_at: null, sent_reply_id: 'msg_r' }) as InboxAnnotationRecord;

async function draw(records: InboxAnnotationRecord[], onOpen?: (jump: SentRowJump) => void) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<SentFeedbackRows groups={commentGroups(records, [AGENT], FILES)} onOpen={onOpen} />);
  });
  return host;
}

const count = (el: Element, words: string) => (el.textContent ?? '').split(words).length - 1;

test.skipIf(!hasDom)('one comment on a whole file: one row naming the file once, no heading, no "1 comment"; the name opens the file', async () => {
  const opened: SentRowJump[] = [];
  const el = await draw([onFile('f1', 'att_wide', { type: 'GLOBAL_COMMENT', text: 'This was a good one.' })], (jump) => opened.push(jump));
  expect(count(el, 'checkout-wide.png')).toBe(1);
  expect(el.querySelector('.ib-sf-head')).toBeNull();
  expect(el.textContent).not.toContain('1 comment');
  const row = el.querySelector('[data-sent-row]')!;
  expect(row.textContent).toContain('checkout-wide.png');
  expect(row.textContent).toContain('This was a good one.');
  // Nothing a screen reader had is lost: the group is still named for the file.
  expect(el.querySelector('[data-sent-group]')!.getAttribute('aria-label')).toBe('On checkout-wide.png');
  await act(async () => (row.querySelector('.ib-sf-anchor') as HTMLElement).click());
  expect(opened).toEqual([{ kind: 'file', attachmentId: 'att_wide' }]);
});

test.skipIf(!hasDom)('three files with one comment each: three rows, each name once', async () => {
  const el = await draw([
    onFile('f1', 'att_wide', { type: 'GLOBAL_COMMENT', text: 'Good.' }),
    onFile('f2', 'att_phone', { type: 'GLOBAL_COMMENT', text: 'Too much padding.' }),
    onFile('f3', 'att_plan', { type: 'GLOBAL_COMMENT', text: 'Ship it.' }),
  ]);
  expect(el.querySelectorAll('[data-sent-row]').length).toBe(3);
  expect(el.querySelectorAll('.ib-sf-head').length).toBe(0);
  for (const name of ['checkout-wide.png', 'checkout-phone.png', 'plan.md']) expect(count(el, name)).toBe(1);
});

test.skipIf(!hasDom)('two comments on one picture: the name once, in the heading with the count; not in the rows', async () => {
  const opened: SentRowJump[] = [];
  const el = await draw(
    [onFile('f1', 'att_phone', { type: 'COMMENT', originalText: 'checkout-phone.png', text: 'The total wraps.' }), onFile('f2', 'att_phone', { type: 'COMMENT', originalText: 'checkout-phone.png', text: 'Pay sits too low.' })],
    (jump) => opened.push(jump),
  );
  expect(count(el, 'checkout-phone.png')).toBe(1);
  expect(el.querySelector('.ib-sf-title')!.textContent).toBe('On checkout-phone.png');
  expect(el.querySelector('.ib-sf-count')!.textContent).toBe('2 comments');
  const rows = [...el.querySelectorAll('[data-sent-row]')];
  expect(rows.map((r) => r.textContent?.trim())).toEqual(['The total wraps.', 'Pay sits too low.']);
  await act(async () => (rows[1] as HTMLElement).click());
  expect(opened).toEqual([{ kind: 'file', attachmentId: 'att_phone' }]);
});

test.skipIf(!hasDom)('a comment on quoted words in a file keeps its quote under the heading; one comment, no count', async () => {
  const el = await draw([onFile('f1', 'att_plan', { type: 'COMMENT', originalText: 'Retry the card twice', text: 'Once is enough.' })]);
  expect(el.querySelector('.ib-sf-title')!.textContent).toBe('On plan.md');
  expect(el.querySelector('.ib-sf-count')).toBeNull();
  expect(el.querySelector('[data-sent-row] .ib-sf-anchor')!.textContent).toBe('“Retry the card twice”');
  expect(count(el, 'plan.md')).toBe(1);
});

test.skipIf(!hasDom)('one comment on a message: its heading, and no count of one; two comments show the count', async () => {
  const onMessage = (id: string, text: string) => ({ ...onFile(id, 'unused', { type: 'COMMENT', originalText: 'the files', text }), attachment_id: '', path: 'msg_b', message: { at: AT } }) as unknown as InboxAnnotationRecord;
  const one = await draw([onMessage('m1', 'Also on the phone?')]);
  expect(one.querySelector('.ib-sf-head')).not.toBeNull();
  expect(one.querySelector('.ib-sf-count')).toBeNull();
  await act(async () => root!.unmount());
  host!.remove();
  const two = await draw([onMessage('m1', 'Also on the phone?'), onMessage('m2', 'And in dark?')]);
  expect(two.querySelector('.ib-sf-count')!.textContent).toBe('2 comments');
});
