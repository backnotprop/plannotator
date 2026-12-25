import { isPersonAuthor } from '@plannotator/core/inbox-types';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxAttachment, InboxAttachmentState, InboxMessageWire, InboxProjectRepo, InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { actionForBlock } from '../actions';
import { ActionChecklist } from '../components/ActionChecklist';
import { hasRunBlocks, runBlockFor } from './RunBlocks/RunBlock';
import { ReplacedQuestionCard, ReplacesLine, type Replacement } from '../components/ReplacedQuestion';
import { AnsweredInReplyCard } from '../components/AnsweredInReplyCard';
import { reopenAnswered, reopensAnswered } from '../data/answeredApi';
import type { ActionRow } from '../components/ReplyAnswers';
import type { SentAnswerGroup } from '../sentReply';
import { MessageBody } from './MessageBody/MessageBody';
import { ReviewAnchorLine } from '../components/ReviewAnchorLine';
import type { MessageActsRef } from './messageActs';
import { farChangeMessage } from '../scheduled/farLinks';
import { SwarmPlanSlot } from '../swarm/SwarmPlanCard';
import { BroughtLine } from '../super/BroughtLine';
import { planCardFor } from '../plan/PlanCard';
import { hasPlanBlock } from '@plannotator/ui/components/plan-card/planModel';
import { skillReactionShownBody } from '@plannotator/core/inbox-folding';
import { PageActionsBody } from './PageActionsBody';
import { inboxPlanShownWords } from '@plannotator/core/inbox-actions';
import type { SentComments } from '../thread/useSentReplies';
import { sentRowFileVersion, type SentRowJump } from '../thread/sentFeedbackRows';
import { DontAskCards } from '../components/DontAsk';
import { ChatQuestionSource } from '../coordinator/QuestionSource';
import { leavingActs, QuestionEnlarge } from './QuestionEnlarge/QuestionEnlarge';

/**
 * A sent reply's row was pressed (parts/SentFeedback): its card, the quoted words in the message (the message alone
 * when they are not found as shown), or the file beside the thread; a file the thread no longer has opens nothing.
 * A file opens at the version `sentRowFileVersion` names.
 */
export function openSentRow(jump: SentRowJump, files: readonly InboxAttachmentState[] | null, acts: MessageActsRef) {
  if (jump.kind === 'quote') acts.current.jumpToQuote({ of: jump.messageId, words: jump.words });
  else if (jump.kind === 'file') {
    const file = files?.find((f) => f.id === jump.attachmentId);
    if (file) acts.current.openFromReply(file, sentRowFileVersion(jump, file));
  } else acts.current.jumpTo(jump);
}

export type MessageBodyData = {
  message: InboxMessageWire;
  answers: ReadonlyMap<string, QuestionAnswer>;
  footers: readonly (string | null)[];
  replaced: readonly (readonly [Replacement | null, QuestionAnswer | null | undefined, InboxQuestion[]])[];
  readOnly: boolean;
  /** The thread's questions moved to another thread (its root's `moved_to`). */
  movedThread?: boolean;
  live: boolean;
  sentAnswers: readonly SentAnswerGroup[] | undefined;
  sentActions: readonly ActionRow[] | undefined;
  /** The comments the person's reply carried, as rows, and the agent it went to (thread/useSentReplies.ts). */
  sentComments?: SentComments;
  files: readonly InboxAttachmentState[] | null;
  personMessageIds: ReadonlySet<string> | null;
  root: string;
  /** The files the thread's messages attached, newest send each, what the message's links may open (links.ts `threadLinkAttachments`). */
  threadAttachments: readonly InboxAttachment[];
  repo: InboxProjectRepo | null;
  codeReview: boolean;
  notes: boolean | null;
  refRepo: { display: string; host?: string } | null;
  name: string;
  comments: readonly Annotation[] | null;
  openComment: string | null;
  revealedComment: string | null;
  side: boolean;
  /** The file open beside the thread, for a message whose questions list things to look at (else null: no redraw). */
  openFile?: string | null;
  /** A thread from another linked machine: its name, so a routine's editor link reads as plain words. */
  farMachine?: string | null;
  /** A file the message names opens beside the thread (approval "inbox-file-refs-open-viewer"). */
  fileRefs: boolean;
  acts: MessageActsRef;
  /** Only this question's card (the thread's questions view, thread/QuestionsOnly.tsx): nothing else of the message. */
  only?: string;
};

/** A message's action items as its checklist card (the body's, and the questions view's). */
export function drawActionItems(d: MessageBodyData, records: readonly InboxQuestion[]) {
  const id = d.message.id;
  return <ActionChecklist actions={[...records]} agent={d.name} refRepo={d.refRepo} author={d.message.author} readOnly={!d.live} onMark={(action, mark) => d.acts.current.markAction(id, action.key, mark)} />;
}

export function drawMessageBody(d: MessageBodyData) {
  // A skill emoji's reply is a reply like any other whose words read "🦃 /bro" (core inbox-skill-reaction.ts).
  const far = farChangeMessage(d.message, d.farMachine);
  // "Sent from the page" (experimental `views`): the person reads what they pressed, as text, never the agent's lead line.
  if (far.page_actions) return <PageActionsBody messageId={far.id} actions={far.page_actions.actions} />;
  // A plan's Start or Send back: the person's own bubble says what they did, never the lead line the agent reads.
  const message = far.skill_reaction ? { ...far, body: skillReactionShownBody(far) } : far.plan_result && isPersonAuthor(far.author) ? inboxPlanShownWords(far) : far;
  // A swarm's plan card (`swarm propose`): the card while Swarm is on and the thread's read has its plan, else its words.
  if (message.swarm_plan && !d.only) return <SwarmPlanSlot message={message} fallback={wordsOf(d, message)} />;
  return wordsOf(d, message);
}

function wordsOf(d: MessageBodyData, message: InboxMessageWire) {
  const { acts } = d;
  const id = message.id;
  const isAgent = message.author.kind === 'agent';
  const questions = message.questions ?? [];
  const at = (key: string) => questions.findIndex((q) => q.key === key);
  return (
    <DontAskCards message={message} on={isAgent && !d.movedThread}>
      {message.review_anchor && !d.only && <ReviewAnchorLine anchor={message.review_anchor} resolved={!!message.review_resolved} />}
      <QuestionEnlarge draw={(key, leave) => wordsOf({ ...d, only: key, comments: null, openComment: null, revealedComment: null, acts: leavingActs(acts, leave) }, message)}>
      <MessageBody
        message={message}
        sentAnswers={d.sentAnswers}
        sentActions={d.sentActions}
        replyFiles={d.files && d.personMessageIds ? { files: d.files, personMessageIds: d.personMessageIds, onOpen: (file, version) => acts.current.openFromReply(file, version) } : undefined}
        onJumpQuestion={(target) => acts.current.jumpTo(target)}
        sentComments={d.sentComments}
        onOpenSentRow={(jump) => openSentRow(jump, d.files, acts)}
        projectRoot={d.root}
        threadAttachments={d.threadAttachments}
        openInFiles={d.codeReview}
        {...(d.notes === null ? {} : { contextNotes: d.notes ? { onOpen: (note) => acts.current.noteChips(id).onOpen?.(note) } : {} })}
        repo={d.repo}
        onOpenAttachment={(attachment, start, view) => acts.current.openFromMessage(attachment, view ?? null, start ? () => acts.current.setPageStart({ id: attachment.id, start }) : undefined)}
        onOpenFileRef={d.fileRefs ? (ref) => acts.current.openFileRef(id, ref) : undefined}
        // A skill the person's message used: read where it was typed when the message says, else here, else on a linked computer.
        onOpenSkill={isAgent ? undefined : (name) => acts.current.openFileRef(id, { path: name, skill: true })}
        onOpenInlineImage={(image) => acts.current.openFromMessage(image)}
        pictureComments={isAgent && d.live}
        onOpenChoiceFile={acts.current.openOptionSet ? (key, image, choice) => acts.current.openOptionSet?.(id, key, image, choice) : undefined}
        onTryPrototype={isAgent ? (key, question) => acts.current.tryPrototype(id, key, question) : undefined}
        readOnly={d.readOnly}
        onlyQuestion={d.only}
        openFile={d.openFile}
        movedThread={d.movedThread}
        answers={d.answers}
        onPick={(key, answer) => acts.current.pick(id, key, answer)}
        footerFor={(key) => d.footers[at(key)] ?? null}
        skipStays={isAgent && d.live}
        renderReplacedCard={(key, number) => {
          const i = at(key);
          const q = questions[i];
          const shown = d.replaced[i];
          if (q?.state === 'answered_in_reply' && q.answered_in_reply) {
            return <AnsweredInReplyCard question={q} number={number} total={questions.length} by={message.author} readOnly={!d.live || !reopensAnswered(id)} onJump={(target) => acts.current.jumpTo(target)} onReopen={() => reopenAnswered(id, q.key)} refRepo={d.refRepo} />;
          }
          if (!q || !shown?.[0]) return undefined;
          return <ReplacedQuestionCard question={q} number={number} total={questions.length} replacement={shown[0]} answer={shown[1] === undefined ? q.answer : shown[1]} onJump={(target) => acts.current.jumpTo(target)} refRepo={d.refRepo} />;
        }}
        renderReplacesLine={(key) => {
          const old = d.replaced[at(key)]?.[2] ?? [];
          const q = questions[at(key)];
          return <>{q && <ChatQuestionSource message={message} question={q} />}
            {old.length > 0 && <ReplacesLine old={old} onJump={(target) => acts.current.jumpTo(target)} />}</>;
        }}
        renderRunBlock={isAgent && hasRunBlocks(message.body) ? (block) => runBlockFor(message, block, d.name) : undefined}
        renderPlan={isAgent && !d.only && hasPlanBlock(message.body) ? (block) => planCardFor(message, block, d.live) : undefined}
        renderActions={
          isAgent && (message.actions?.length ?? 0) > 0
            ? {
                recordFor: (block) => actionForBlock(message.body, message.actions, block),
                render: (records) => drawActionItems(d, records),
              }
            : undefined
        }
        comments={
          d.comments
            ? {
                annotations: d.comments,
                onDelete: acts.current.deleteMessageComment && ((commentId) => acts.current.deleteMessageComment!(commentId)),
                onSave: (annotation) => acts.current.saveMessageComment(id, annotation),
                onUnanchored: (report) => acts.current.noteUnanchored(report),
                onPainted: () => acts.current.repaintHits(id),
                onOpen: (commentId) => acts.current.openListAt(commentId),
                openId: d.openComment,
                revealed: d.revealedComment,
                onSide: d.side ? (selected, source) => acts.current.onSide?.(selected, source) : undefined,
              }
            : undefined
        }
      />
      </QuestionEnlarge>
      {/* A super thread's event its agent brought to the person: one quiet line of why (super/BroughtLine.tsx). */}
      {message.super_event && !d.only && <BroughtLine event={message.super_event} />}
    </DontAskCards>
  );
}
