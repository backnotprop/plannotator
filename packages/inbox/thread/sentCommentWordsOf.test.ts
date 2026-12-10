/**
 * A folded comments-only reply's line in the window (Thread.tsx passes `sentCommentWordsOf(files, id)` to
 * `foldSnippet`): its comments are read from the thread's files read as the route builds it from a real store
 * (packages/server/inbox-attachments.ts: `annotations` = waiting, `earlier_annotations` and
 * `sent_message_annotations` = sent). What regresses: reading the waiting list, where a sent comment never is, so
 * every such line read "Sent comments".
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldSnippet, sentCommentWords } from '@plannotator/core/inbox-folding';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { InboxStore } from '../../shared/inbox/store';
import { sentCommentShown } from '../../shared/inbox/sent-comment-rows';
import { sentCommentWordsOf, type SentFilesModel } from './useSentReplies';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const comment = (id: string, originalText: string, text: string) => ({ id, type: 'COMMENT' as const, blockId: 'block-0', startOffset: 0, endOffset: originalText.length, originalText, text, createdA: 1 });

test("a folded comments-only reply reads its comments from the files read's sent lists, not the waiting one", () => {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-inbox-sent-words-'));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'harbor', root: '/work/harbor' });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: 's1', name: 'Claude Code' }, body: 'The scheduler loads the tide table at startup.' }).message;
  store.saveMessageAnnotation(asked.id, comment('ann-1', 'the tide table', 'Which version?'));
  const feedback = '# Feedback on your messages\n\nThe following feedback is on the text of your messages in this thread, one section per message.\n\n---';
  const reply = store.sendReply(asked.id, { idempotency_key: 'r1', feedback, annotation_ids: ['ann-1'] }).reply!;
  store.saveMessageAnnotation(asked.id, comment('ann-2', 'at startup', 'A draft, not sent.'));

  // The thread's files read, as the route builds it.
  const lists = store.threadAnnotationLists(asked.thread_id);
  const files = { attachments: [], annotations: lists.pending, earlier_annotations: lists.earlier, sent_message_annotations: lists.onMessages.map(sentCommentShown) } as unknown as SentFilesModel;
  const messages = store.thread(asked.thread_id)!.messages as InboxMessageWire[];
  const shown = messages.find((m) => m.id === reply.id)!;

  expect(foldSnippet(shown, messages, undefined, (id) => sentCommentWordsOf(files, id))).toEqual({ kind: 'words', text: 'Which version?' });
  // The waiting list (what the window first passed) never holds a sent comment.
  expect(foldSnippet(shown, messages, undefined, (id) => sentCommentWords(files.annotations, id))).toEqual({ kind: 'words', text: 'Sent comments' });
  // An older Inbox without `sent_message_annotations`: its comments on files still read; none here, so the fallback.
  expect(sentCommentWordsOf({ ...files, sent_message_annotations: undefined }, reply.id)).toEqual([]);
});
