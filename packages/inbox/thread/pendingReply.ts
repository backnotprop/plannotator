import type { InboxAttachmentState, InboxMessageWire, InboxQuestion, InboxThread, InboxUpload } from '@plannotator/core/inbox-types';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import type { SendDrawn } from '../data/actions/sendDraw';
import { fileNowSha } from '../data/artifactMarks';
import { sentAnswersOf } from '../sentReply';
import { latestBy } from '../replyRecipients';
import { wordsMessage } from '../sendTargets';
import { whenTime } from '../format';
import { newUuid } from '../uuid';

/** A reply drawn before the Inbox gave it its id: its `id` is this window's own, for its row and its answers only. */
export const isPendingReply = (message: Pick<InboxMessageWire, 'id'>): boolean => message.id.startsWith('send-');

/** The same reply body, answer groups and tiles as a read, without changing the thread used for routing or drafts. */
export function pendingReply(thread: InboxThread, words: string, picks: ReadonlyMap<string, QuestionAnswer | null>,
  uploads: readonly InboxUpload[], nameOf: (m: InboxMessageWire) => string, quote: InboxMessageWire['quote'], noteOpen: (at: string) => boolean = () => false,
  recipient?: { session: string; host?: string }): Omit<SendDrawn, 'ended'> {
  const key = newUuid();
  const id = 'send-' + key;
  // Match the chip at the press. A participant who hasn't written yet has
  // no message to answer, so the preview needs an explicit addressee.
  const target = recipient && latestBy(thread, recipient.session);
  const message: InboxMessageWire = {
    id, idempotency_key: key, thread_id: thread.thread_id, project_id: thread.project.id,
    reply_to: (target ?? wordsMessage(thread)).id,
    ...(!target && recipient?.host ? { to: { host: recipient.host, session: recipient.session } } : {}),
    author: { kind: 'person' }, body: words, created_at: new Date().toISOString(),
    subject: null, resolved_at: null, quote,
    attachments: uploads.map(u => ({
      ...u, id: u.upload_id, path: u.name, named_path: null, sent_sha256: u.sha256,
      sent_mtime: u.created_at, sent_at: u.created_at,
    })),
  };
  const writing = new Set<string>();
  const asking = thread.messages.map(m => !m.questions ? m : {
    ...m, questions: m.questions.map(q => {
      if (q.state !== 'open' && q.state !== 'picked') return q;
      const at = m.id + '/' + q.key;
      const answer = picks.has(at) ? picks.get(at) : q.answer;
      if (!answer || isQuestionAnswerEmpty(answer)) return q;
      if (hasWords(answer) || hasWords(q.answer) || noteOpen(at)) writing.add(at);
      return { ...q, answer, sent_reply_id: id };
    }),
  });
  const answers = sentAnswersOf(message, asking, m => nameOf(m) + "'s message, " + whenTime(m.created_at));
  const count = answers.reduce((n, group) => n + group.answers.length, 0);
  // The body's normal parser separates this summary from the words and draws the groups from the answers.
  if (count) message.body = `Answered ${count} question${count === 1 ? '' : 's'}.\n\n${words}`;
  return { key, words, message, answers, writing };
}

/**
 * A message's files as its tiles draw them. The thread's files are read after the thread, and after a new message: until
 * then the message's own record of each stands in, at the same height, with what this window last heard of the file on disk.
 */
export function messageTiles(message: InboxMessageWire, files: readonly InboxAttachmentState[]): InboxAttachmentState[] {
  return (message.attachments ?? []).map(a => files.find(file => file.id === a.id) ?? {
    ...a, message_id: message.id, current: { sha256: fileNowSha(a.id, a.sent_sha256) ?? a.sent_sha256, size: a.size, mtime: a.sent_mtime },
    changed_since_sent: false, unavailable: null,
  });
}

/** The answer holds words of the person's own: an "Other…", a free-text answer or a note. */
const hasWords = (answer: QuestionAnswer | null | undefined) => !!(answer?.other || answer?.text || answer?.note);

/** A question whose picked answer goes with a reply already drawn: its card is small from that frame on, so it never shrinks under the reply. */
export type ClosingQuestion = InboxQuestion & { closing?: boolean };

/**
 * Collapse a picked card as its reply leaves, so confirmation cannot move the text below it; until then (its answers
 * still saving) every card takes words and picks as before, and they go with the Send. A card the person was writing
 * in (`SendDrawn.writing`) keeps its fields until the reply lands: what they type or dictate right after the press,
 * its first save still running or not, is saved as before.
 */
export function previewPicks(message: InboxMessageWire, sends: readonly Pick<SendDrawn, 'message' | 'answers' | 'writing' | 'leaving'>[]): InboxMessageWire {
  if (!message.questions?.length || !sends.length) return message;
  const groups = sends.flatMap(send => send.answers.filter(group => group.messageId === message.id)
    .map(group => ({ group, id: send.message.id, writing: send.writing, leaving: send.leaving })));
  if (!groups.length) return message;
  return { ...message, questions: message.questions.map(q => {
    const sent = groups.find(({ group }) => group.answers.some(a => a.key === q.key));
    if (!sent || sent.writing.has(message.id + '/' + q.key) || hasWords(q.answer)) return q;
    return sent.leaving ? { ...q, state: 'sent', sent_reply_id: sent.id } : { ...q, closing: true };
  }) };
}

/** Whether a question's note is open in the thread, empty or not (`<message id>/<key>`), read once, at the press. */
export const noteOpenIn = (body: HTMLElement | null) => (at: string): boolean => {
  const [id, key] = [at.slice(0, at.indexOf('/')), at.slice(at.indexOf('/') + 1)];
  return !!body?.querySelector(`[data-message-article="${CSS.escape(id)}"] [data-question-key="${CSS.escape(key)}"] [data-question-note-label]`);
};
