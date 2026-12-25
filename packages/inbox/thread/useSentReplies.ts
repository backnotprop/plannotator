/**
 * What each of the person's sent replies carried, read from the thread's records, for drawing under its words
 * (Thread.tsx passes each reply its own): the action items (`sentActionsOf`), the answers (`sentAnswersOf`) and the
 * comments (`sentCommentRecords`, `commentGroups`), with the agent "What <agent> got" names. Each reply's value stays
 * the same object while it is equal: a message arriving redraws no reply's body.
 */
import { isAgentAuthor, isPersonAuthor } from '@plannotator/core/inbox-types';
import { useMemo, useRef } from 'react';
import type { InboxAnnotationRecord, InboxMessageWire } from '@plannotator/core/inbox-types';
import { sentCommentWords } from '@plannotator/core/inbox-folding';
import type { AttachmentsModel } from '../api';
import { whenTime } from '../format';
import { messageAuthorName } from '../scriptAuthor';
import { sentAnswersOf, type SentAnswerGroup } from '../sentReply';
import type { ActionRow } from '../components/ReplyAnswers';
import { keepEqualByKey } from './keepEqual';
import { sentActionsOf } from './sentActions';
import { addressedHostName } from './lineNames';
import { commentGroups, replyAgentName, sentCommentRecords, type InboxSentCommentShown, type SentGroup } from './sentFeedbackRows';

/**
 * The thread's files read with the comments a Send carried on messages' text (additive; absent from an older Inbox or
 * linked computer), each cut to what a row shows (`shown_cut`).
 */
export type SentFilesModel = AttachmentsModel & { sent_message_annotations?: InboxSentCommentShown[] };

/** One reply's comments as rows (null: draw its feedback text, `sentCommentRecords`), and the agent it went to. */
export interface SentComments {
  groups: SentGroup[] | null;
  agent: string;
}

/** Every comment record a Send carried that the thread's files read serves, or null when it does not serve them all. */
export function sentRecordsOf(files: SentFilesModel | null): InboxAnnotationRecord[] | null {
  if (!files || files.sent_message_annotations === undefined) return null;
  return [...(files.earlier_annotations ?? []), ...files.sent_message_annotations];
}

const agentNameOf = (message: InboxMessageWire) => messageAuthorName(message as never);

/**
 * The words of the comments `replyId` carried, oldest first, from the thread's files read (a folded comments-only
 * reply's line, `foldSnippet`): its SENT lists, never `annotations`, which holds only the comments waiting for a Send.
 */
export function sentCommentWordsOf(files: SentFilesModel | null, replyId: string): string[] {
  return sentCommentWords(sentRecordsOf(files) ?? files?.earlier_annotations ?? [], replyId);
}

/** `nameOf`: a message's author as the thread names it (thread/authorNames.tsx), for "<agent>'s message, <time>". */
export function useSentReplies(messages: readonly InboxMessageWire[], files: SentFilesModel | null, nameOf: (message: InboxMessageWire) => string = agentNameOf) {
  const heldActions = useRef<ReadonlyMap<string, ActionRow[]> | null>(null);
  const sentActionsByReply = useMemo(() => (heldActions.current = keepEqualByKey(heldActions.current, sentActionsOf(messages))), [messages]);

  // The person's own sent replies are drawn in their words, with the answers they carried read from the questions
  // (sentReply.ts): never the agent-facing answers section. Its times read "8:22 PM" today and "Nov 1, 8:22 PM"
  // after midnight: a new day builds it again.
  const day = new Date().toDateString();
  const heldAnswers = useRef<ReadonlyMap<string, SentAnswerGroup[]> | null>(null);
  const sentAnswersByReply = useMemo(() => {
    const out = new Map<string, SentAnswerGroup[]>();
    // Only replies that carried answers, read against only the messages that asked: every reply against every message is 10,000 × 10,000 on a long thread.
    const asking = messages.filter((m) => isAgentAuthor(m.author) && m.questions?.some((q) => q.answer !== null && q.sent_reply_id));
    const carried = new Set(asking.flatMap((m) => m.questions!.map((q) => q.sent_reply_id)));
    for (const m of messages) {
      if (!isPersonAuthor(m.author) || !carried.has(m.id)) continue;
      const groups = sentAnswersOf(m, asking, (asked) => `${nameOf(asked)}'s message, ${whenTime(asked.created_at)}`);
      if (groups.length > 0) out.set(m.id, groups);
    }
    return (heldAnswers.current = keepEqualByKey(heldAnswers.current, out));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `day` is the key, not an input.
  }, [messages, day, nameOf]);

  const heldComments = useRef<ReadonlyMap<string, SentComments> | null>(null);
  const sentCommentsByReply = useMemo(() => {
    const records = sentRecordsOf(files);
    // A files read may lack a list (a partial answer): read as none, as the rest of the thread does.
    const fileList = [...(files?.attachments ?? []), ...(files?.inline_images ?? [])];
    const out = new Map<string, SentComments>();
    for (const m of messages) {
      if (!isPersonAuthor(m.author)) continue;
      const mine = sentCommentRecords(m, records);
      out.set(m.id, { groups: mine ? commentGroups(mine, messages, fileList, nameOf) : null, agent: replyAgentName(m, messages, (host, session) => addressedHostName(host, session, messages)) });
    }
    return (heldComments.current = keepEqualByKey(heldComments.current, out));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `day` is the key, not an input.
  }, [messages, files, day, nameOf]);

  return { sentActionsByReply, sentAnswersByReply, sentCommentsByReply };
}
