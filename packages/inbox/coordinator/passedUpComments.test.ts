/**
 * Which of the asking thread's waiting comments go with a passed-up question's Send (the person, 2026-12-16: "In
 * coordinator mode, I can't annotate questions that are proxied").
 *
 * What regresses if this fails: a comment the person made on the card stays behind when they press Send, or the Send
 * takes one that belongs to another question still waiting, or to the thread's other work.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxAnnotationRecord, InboxThread } from '@plannotator/core/inbox-types';
import { InboxStore } from '../../shared/inbox/store';
import { commentsWithQuestion } from './passedUpComments';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const BODY = [
  'Two calls. ![The start](start.png)',
  '',
  ':::question',
  'Which header should we ship?',
  '',
  '- [ ] Compact — ![Compact](compact.png)',
  '- [ ] Tall — ![Tall](tall.png)',
  ':::',
  '',
  ':::question',
  'Should the footer stay?',
  '',
  '- [ ] Keep it',
  '- [ ] Drop it',
  '',
  'Shows: ![The footer](footer.png)',
  ':::',
].join('\n');

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-passed-up-comments-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'shop', root: '/work/shop' });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'codex', session: 'ses_w', name: 'Codex' }, body: BODY, subject: 'Header' }).message;
  const thread = structuredClone(store.windowThread(asked.thread_id)!) as InboxThread;
  // The message's pictures, captured as files of the thread.
  const picture = (ref: string) => ({ id: `att_${ref}`, ref, path: `/work/shop/${ref}`, named_path: null, name: ref, kind: 'image' });
  (thread.messages[0] as { inline_images?: unknown }).inline_images = ['start.png', 'compact.png', 'tall.png', 'footer.png'].map(picture);
  const [header, footer] = thread.messages[0]!.questions!;
  const record = (id: string, more: Partial<InboxAnnotationRecord>, annotation: Record<string, unknown> = {}): InboxAnnotationRecord => ({
    id, project_id: project.id, thread_id: thread.thread_id, message_id: asked.id, attachment_id: '', path: asked.id, version: 'current',
    annotation: { id, type: 'COMMENT', text: 'x', originalText: '', blockId: '', ...annotation }, created_at: '', updated_at: '', removed_at: null, sent_reply_id: null, ...more,
  });
  const onWords = (id: string, words: string, more: Record<string, unknown> = {}) => record(id, { message: { at: asked.created_at } as never }, { originalText: words, ...more });
  const onFile = (id: string, ref: string) => record(id, { attachment_id: `att_${ref}`, path: `/work/shop/${ref}` });
  const ids = (records: InboxAnnotationRecord[], key: string) => commentsWithQuestion(records, thread, asked.id, key).map((r) => r.id);
  return { thread, asked, header: header!, footer: footer!, onWords, onFile, record, ids };
}

test('a question takes the comments on its words and pictures, never another waiting question’s', () => {
  const w = world();
  const all = [w.onWords('prompt', 'Which header should we ship?'), w.onWords('choice', 'Compact'), w.onWords('footer', 'Should the footer stay?'), w.onFile('tall', 'tall.png'), w.onFile('footer-picture', 'footer.png')];
  expect(w.ids(all, w.header.key)).toEqual(['prompt', 'choice', 'tall']);
  expect(w.ids(all, w.footer.key)).toEqual(['footer', 'footer-picture']);
});

test('what stands around the questions goes with the first Send; once the other question is answered, so does what was left on it', () => {
  const w = world();
  const all = [w.onWords('intro', 'Two calls.'), w.onFile('start', 'start.png'), w.onWords('footer', 'Should the footer stay?')];
  expect(w.ids(all, w.header.key)).toEqual(['intro', 'start']);
  w.footer.state = 'sent';
  w.footer.sent_reply_id = 'msg_reply';
  expect(w.ids(all, w.header.key)).toEqual(['intro', 'start', 'footer']);
});

test('the thread keeps the rest: another message’s, a guided review’s, one that tags an agent', () => {
  const w = world();
  const all = [
    w.record('other-message', { message_id: 'msg_other', message: { at: '' } as never }, { originalText: 'Which header should we ship?' }),
    w.record('other-file', { message_id: 'msg_other', attachment_id: 'att_other' }),
    w.record('guide', { guide: { scope: 'general', title: 'Review' } as never }),
    w.onWords('tagged', 'Compact', { mentions: ['ses_pi'] }),
  ];
  expect(w.ids(all, w.header.key)).toEqual([]);
});
