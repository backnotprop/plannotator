/**
 * The comments that go with a passed-up question's Send. They are the asking thread's own draft (its pane shows the
 * same ones); this card's Send takes the ones that belong to its question:
 *
 * - on the words of its message, except another question's that still waits for its own answer;
 * - on the message's files and on the files its question shows, except one only such another question shows;
 * - on its prototypes.
 *
 * The rest wait in the thread: a guided review's, another message's, and one that tags an agent (the thread's Send
 * decides who hears of a tag).
 */
import { isPersonAuthor } from '@plannotator/core/inbox-types';
import { inboxStillAnswerable } from '@plannotator/core/inbox-questions';
import { questionAround } from '@plannotator/core/inbox-question-alone';
import type { InboxAnnotationRecord, InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi, type AttachmentsModel } from '../api';
import { threadLinkAttachments } from '../artifacts';
import { annotationOf, attachmentFeedback, questionOfComment } from '../attachments';
import { withPictures } from '../commentPictureFiles';
import { withCommentWrites, type CommentWrite } from '../commentSaves';
import { readFeedbackTexts } from '../data/queries/feedbackTexts';
import { shownThreadFiles } from '../data/queries/files';
import { drawnInPlace } from '../decisions/cardFiles';
import { messageAttachmentForLink } from '../links';
import { prototypeNames, questionPrototypePages } from '../prototypes';
import { INBOX_REPLY_SKILL_AUDIENCE, annotationSkillTexts, inboxSkillsBlock, withSkillsBlock } from '../skills';
import { commentTags } from '../thread/helpers';
import { notRemoved } from '../unsavedComments';

/** What a question shows and tries: its files' ids and its prototypes' sites. */
function shownBy(q: InboxQuestion, message: InboxMessageWire, thread: InboxThread): Set<string> {
  const ids = new Set<string>();
  const linked = { attachments: message.attachments ?? [], thread: threadLinkAttachments(thread.messages), root: thread.project.root, base: message.base_path ?? null };
  for (const src of [...drawnInPlace(q), ...questionAround(message.body, q.key).map((item) => item.src)]) {
    const inline = message.inline_images?.find((image) => image.ref === src);
    const file = inline ?? messageAttachmentForLink(src, linked);
    if (file) ids.add(file.id);
  }
  for (const page of questionPrototypePages(q, message, thread.project.root).pages) if (page) ids.add(page.kind === 'file' ? page.attachmentId : page.siteId);
  return ids;
}

/** Those of the thread's waiting comments that go with this question's Send, in the order they were made. */
export function commentsWithQuestion<R extends InboxAnnotationRecord>(records: readonly R[], thread: InboxThread, messageId: string, key: string): R[] {
  const message = thread.messages.find((m) => m.id === messageId);
  const q = message?.questions?.find((x) => x.key === key);
  if (!message || !q || records.length === 0) return [];
  const others = (message.questions ?? []).filter((x) => x.key !== key && inboxStillAnswerable(x));
  const mine = shownBy(q, message, thread);
  const theirs = new Set(others.flatMap((x) => [...shownBy(x, message, thread)]));
  return records.filter((record) => {
    if (record.guide || commentTags(record).length > 0) return false;
    if (record.message) {
      if (record.message_id !== messageId) return false;
      const on = questionOfComment(annotationOf(record), message.body);
      return !on || !others.some((x) => x.key === on.question.key);
    }
    const id = record.live ? record.live.site_id : record.attachment_id;
    return mine.has(id) || (!record.live && record.message_id === messageId && !theirs.has(id));
  });
}

/** A reply's part for its comments, as the thread's own Send writes it: none of them, and it is empty. */
export interface CarriedComments {
  records: InboxAnnotationRecord[];
  input: { feedback?: string; annotation_ids?: string[]; uploads?: string[] };
}

/**
 * The comments for these questions of one message, as this window shows them with the writes that ended since the
 * press; a thread nothing here shows is asked. One its computer does not answer for has none to add.
 */
export async function carriedComments(thread: InboxThread | null, messageId: string, keys: readonly string[], writes: readonly CommentWrite[]): Promise<CarriedComments> {
  const none: CarriedComments = { records: [], input: {} };
  if (!thread) return none;
  const model: AttachmentsModel | null = shownThreadFiles(thread.thread_id) ?? (await inboxApi.attachments(thread.thread_id).catch(() => null));
  if (!model?.annotations) return none;
  const all = notRemoved(withCommentWrites(model.annotations, writes, thread.thread_id));
  const wanted = new Set(keys.flatMap((key) => commentsWithQuestion(all, thread, messageId, key).map((record) => record.id)));
  const records = all.filter((record) => wanted.has(record.id));
  if (records.length === 0) return none;
  const files = [...(model.attachments ?? []), ...(model.inline_images ?? [])];
  const written = attachmentFeedback(records, files, await readFeedbackTexts(records, files), thread.project.root, {
    personMessageIds: new Set(thread.messages.filter((m) => isPersonAuthor(m.author)).map((m) => m.id)),
    messageBodies: new Map(thread.messages.map((m) => [m.id, m.body])),
    prototypeNames: prototypeNames(thread.messages, thread.project.root),
    all,
  });
  const feedback = withSkillsBlock(written, await inboxSkillsBlock(annotationSkillTexts(records), INBOX_REPLY_SKILL_AUDIENCE, undefined, undefined, thread.thread_id));
  const uploads = withPictures([], records);
  return { records, input: { ...(feedback ? { feedback } : {}), annotation_ids: records.map((record) => record.id), ...(uploads.length > 0 ? { uploads } : {}) } };
}
