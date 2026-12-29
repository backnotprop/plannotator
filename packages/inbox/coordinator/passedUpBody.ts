/**
 * A passed-up question's message drawn with its thread's own parts (parts/MessageHead.tsx `drawMessageHead`,
 * parts/MessageBodyView.tsx `drawMessageBody`), whole, as its thread draws it, over that thread's draft. Only the wiring is the chat's: a pick
 * saves on the worker's question (passedUpAnswers.ts), a file opens beside the chat in the worker's file pane, a comment
 * is the worker thread's (usePassedUpComments.ts), and "Show in thread" opens it.
 */
import type { PrototypeQuestion } from '../prototypes';
import { inboxStillAnswerable } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { threadLinkAttachments } from '../artifacts';
import { replacedBy, replacementOf } from '../components/ReplacedQuestion';
import type { MessageBodyData } from '../parts/MessageBodyView';
import type { MessageActs } from '../parts/messageActs';
import type { MessageBodyProps } from '../parts/MessageBody/types';
import { questionFooter } from '../thread/questionFooter';
import type { MessageHeadData } from '../parts/MessageHead';
import type { CopyMenuHost } from '../components/CopyMenus';
import type { FileView } from '../fileView';
import { agentName, fullTime, whenTime } from '../format';

const NONE: InboxQuestion[] = [];
const nothing = () => {};

export interface PassedUpWiring {
  /** A question of the message changed: saved on the worker's question. */
  change: (key: string, answer: QuestionAnswer | null) => void;
  /** `view`: the file opens in this view, not the person's choice (a card's Based on: full). */
  openFile?: (file: { id: string; name: string }, view?: FileView | null) => void;
  tryPrototype: (key: string, question?: PrototypeQuestion) => void;
  /** A picture choice's zoom: the worker's own viewer over the question's choices, with Pick. */
  openChoice?: NonNullable<MessageActs['openOptionSet']>;
  /** Opens the worker's thread (on the question). */
  openThread: () => void;
  comments: NonNullable<MessageBodyProps['comments']>;
}

/** The handlers a message's parts call (parts/messageActs.ts), each one the chat's wiring or nothing. */
export function passedUpActs(wire: PassedUpWiring): MessageActs {
  return {
    openFromReply: nothing,
    jumpTo: () => wire.openThread(),
    noteChips: () => ({}),
    openFromMessage: (file, view) => wire.openFile?.({ id: file.id, name: file.name ?? 'File' }, view),
    openOptionSet: wire.openChoice ?? null,
    setPageStart: nothing,
    pick: (_messageId, key, answer) => wire.change(key, answer),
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
    tryPrototype: (_messageId, key, question) => wire.tryPrototype(key, question),
    takeBackOf: () => null,
    openFileRef: nothing,
    jumpToQuote: () => wire.openThread(),
  };
}

/** What the thread's `bodyData` gives a waiting agent message, here the passed-up one drawn whole, as in its thread. */
export function passedUpBodyData({ thread, message, answerOf, readOnly, name, comments, acts, only }: {
  thread: InboxThread;
  message: InboxMessageWire;
  /** The answer the card holds for its Send, for a question that still takes one; any other shows its record's. */
  answerOf: (q: InboxQuestion) => QuestionAnswer | null;
  readOnly: boolean;
  name: string;
  comments: NonNullable<MessageBodyProps['comments']> | null;
  acts: { readonly current: MessageActs };
  /** One question's card alone (the chat's "Only the questions"), as the thread's questions view draws it. */
  only?: string;
}): MessageBodyData {
  const questions = message.questions ?? [];
  const answers = new Map<string, QuestionAnswer>();
  for (const x of questions) {
    const shown = inboxStillAnswerable(x) ? answerOf(x) : x.answer;
    if (shown) answers.set(x.key, shown);
  }
  return {
    message,
    answers,
    footers: questions.map((x) => { const answer = answerOf(x); return questionFooter(thread.messages, message, answer && x.state === 'open' ? { ...x, state: 'picked', answer, picked_at: x.picked_at ?? new Date().toISOString() } : x); }),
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
    ...(only ? { only } : {}),
  };
}

/** What the thread's message head draws from (parts/MessageHead.tsx `drawMessageHead`), for this message in the chat. */
export function passedUpHeadData({ message, threadName, phone, acts, copy }: {
  message: InboxMessageWire;
  /** Where it was asked: in the chat the thread's name stands where the thread says its folder. */
  threadName: string;
  phone: boolean;
  acts: { readonly current: MessageActs };
  copy: { readonly current: CopyMenuHost };
}): MessageHeadData {
  const name = agentName(message.author);
  return {
    message, phone, one: true, isNew: false, revealed: false,
    time: whenTime(message.created_at), fullWhen: fullTime(message.created_at),
    name, nameSaid: name, nameTip: name, named: null, kind: null, authorLabel: null, nameMenu: null,
    folder: threadName, home: '', toLabel: 'you', soloTo: false, ended: false, tagNames: null,
    fileCount: 0, filesOpen: false, changed: 0,
    live: true, face: null, acts, copy,
  };
}
