import type { InboxAttachmentState, InboxMessageWire, InboxThread, InboxUpload } from '@plannotator/core/inbox-types';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import type { SendDrawn } from '../data/actions/sendDraw';
import { sentAnswersOf } from '../sentReply';
import { wordsMessage } from '../sendTargets';
import { whenTime } from '../format';
import { newUuid } from '../uuid';

/** The same reply body, answer groups and tiles as a read, without changing the thread used for routing or drafts. */
export function pendingReply(thread: InboxThread, words: string, picks: ReadonlyMap<string, QuestionAnswer | null>,
  uploads: readonly InboxUpload[], nameOf: (m: InboxMessageWire) => string, quote: InboxMessageWire['quote']): SendDrawn {
  const key = newUuid();
  const id = 'send-' + key;
  const message: InboxMessageWire = {
    id, idempotency_key: key, thread_id: thread.thread_id, project_id: thread.project.id,
    reply_to: wordsMessage(thread).id, author: { kind: 'person' }, body: words, created_at: new Date().toISOString(),
    subject: null, resolved_at: null, quote,
    attachments: uploads.map(u => ({
      ...u, id: u.upload_id, path: u.name, named_path: null, sent_sha256: u.sha256,
      sent_mtime: u.created_at, sent_at: u.created_at,
    })),
  };
  const asking = thread.messages.map(m => !m.questions ? m : {
    ...m, questions: m.questions.map(q => {
      if (q.state !== 'open' && q.state !== 'picked') return q;
      const at = m.id + '/' + q.key;
      const answer = picks.has(at) ? picks.get(at) : q.answer;
      return answer && !isQuestionAnswerEmpty(answer) ? { ...q, answer, sent_reply_id: id } : q;
    }),
  });
  const answers = sentAnswersOf(message, asking, m => nameOf(m) + "'s message, " + whenTime(m.created_at));
  const count = answers.reduce((n, group) => n + group.answers.length, 0);
  // The body's normal parser separates this summary from the words and draws the groups from the answers.
  if (count) message.body = `Answered ${count} question${count === 1 ? '' : 's'}.\n\n${words}`;
  return { key, words, message, answers };
}

/** The attachments read can arrive after the thread read. The message already has the sent metadata. */
export function replyTiles(message: InboxMessageWire, files: readonly InboxAttachmentState[]): InboxAttachmentState[] {
  return (message.attachments ?? []).map(a => files.find(file => file.id === a.id) ?? {
    ...a, message_id: message.id, current: { sha256: a.sent_sha256, size: a.size, mtime: a.sent_mtime },
    changed_since_sent: false, unavailable: null,
  });
}

/** Collapse a picked card with its reply, so confirmation cannot move the text below it. */
export function previewPicks(message: InboxMessageWire, sends: readonly SendDrawn[], pending: ReadonlyMap<string, QuestionAnswer | null>): InboxMessageWire {
  if (!message.questions?.length || !sends.length) return message;
  const groups = sends.flatMap(send => send.answers.filter(group => group.messageId === message.id)
    .map(group => ({ group, id: send.message.id })));
  if (!groups.length) return message;
  return { ...message, questions: message.questions.map(q => {
    // While this answer is saving, the queue still accepts the next keystroke or dictation result.
    // Marking it sent now would lock the field, even if the save is later refused.
    if (pending.has(message.id + '/' + q.key)) return q;
    const sent = groups.find(({ group }) => group.answers.some(a => a.key === q.key));
    return sent ? { ...q, state: 'sent', sent_reply_id: sent.id } : q;
  }) };
}
