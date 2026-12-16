/**
 * A passed-up question drawn with its thread's own message parts (parts/MessageBodyView.tsx `drawMessageBody`, as the
 * thread's "Only the questions" draws a card alone), over that thread's draft. Only the wiring is the chat's: a pick
 * saves on the worker's question (passedUpAnswers.ts), a file opens beside the chat in the worker's file pane, a comment
 * is the worker thread's (usePassedUpComments.ts), and "Show in thread" opens it.
 */
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { threadLinkAttachments } from '../artifacts';
import { replacedBy, replacementOf } from '../components/ReplacedQuestion';
import type { MessageBodyData } from '../parts/MessageBodyView';
import type { MessageActs } from '../parts/messageActs';
import type { MessageBodyProps } from '../parts/MessageBody/types';
import { questionFooter } from '../thread/questionFooter';

const NONE: InboxQuestion[] = [];
const nothing = () => {};

export interface PassedUpWiring {
  /** The card's question changed: saved on the worker's question. */
  change: (answer: QuestionAnswer | null) => void;
  openFile?: (file: { id: string; name: string }) => void;
  openOptionSet?: MessageActs['openOptionSet'];
  tryPrototype: () => void;
  /** Opens the worker's thread (on the question). */
  openThread: () => void;
  comments: NonNullable<MessageBodyProps['comments']>;
}

/** The handlers a message's parts call (parts/messageActs.ts), each one the chat's wiring or nothing. */
export function passedUpActs(q: InboxQuestion, wire: PassedUpWiring): MessageActs {
  return {
    openFromReply: nothing,
    jumpTo: () => wire.openThread(),
    noteChips: () => ({}),
    openFromMessage: (file) => wire.openFile?.({ id: file.id, name: file.name ?? 'File' }),
    setPageStart: nothing,
    openOptionSet: (messageId, key, image, choice) => wire.openOptionSet?.(messageId, key, image, choice),
    pick: (_messageId, key, answer) => key === q.key && wire.change(answer),
    markAction: async () => false,
    saveMessageComment: (_messageId, annotation) => wire.comments.onSave(annotation),
    deleteMessageComment: wire.comments.onDelete,
    noteUnanchored: nothing,
    repaintHits: nothing,
    openListAt: (id) => wire.comments.onOpen?.(id),
    toggleMessage: nothing,
    replyToMessage: () => wire.openThread(),
    quoteAtPress: nothing,
    setHeaderOpen: nothing,
    closeHeaderOnEscape: () => nothing,
    tryPrototype: () => wire.tryPrototype(),
    takeBackOf: () => null,
    openFileRef: nothing,
    jumpToQuote: () => wire.openThread(),
  };
}

/** What the thread's `bodyData` gives a waiting agent message's card drawn alone, here for this one question. */
export function passedUpBodyData({ thread, message, q, answer, readOnly, name, comments, acts }: {
  thread: InboxThread;
  message: InboxMessageWire;
  q: InboxQuestion;
  answer: QuestionAnswer | null;
  readOnly: boolean;
  name: string;
  comments: NonNullable<MessageBodyProps['comments']> | null;
  acts: { readonly current: MessageActs };
}): MessageBodyData {
  const questions = message.questions ?? [];
  const answers = new Map<string, QuestionAnswer>();
  for (const x of questions) {
    const shown = x.key === q.key ? answer : x.answer;
    if (shown) answers.set(x.key, shown);
  }
  return {
    message,
    answers,
    footers: questions.map((x) => questionFooter(thread.messages, message, x.key === q.key && answer && x.state === 'open' ? { ...x, state: 'picked', answer, picked_at: x.picked_at ?? new Date().toISOString() } : x)),
    replaced: questions.map((x) => [replacementOf(thread.messages, x), undefined, x.message_id ? replacedBy(thread.messages, x) : NONE] as const),
    readOnly,
    movedThread: !!thread.messages[0]?.moved_to,
    live: true,
    sentAnswers: undefined,
    sentActions: undefined,
    files: null,
    personMessageIds: null,
    root: thread.project.root,
    threadAttachments: threadLinkAttachments(thread.messages),
    repo: thread.project.repo ?? null,
    codeReview: false,
    notes: null,
    refRepo: null,
    name,
    comments: comments?.annotations ?? null,
    openComment: comments?.openId ?? null,
    revealedComment: comments?.revealed ?? null,
    side: false,
    farMachine: null,
    fileRefs: false,
    acts,
    only: q.key,
  };
}
