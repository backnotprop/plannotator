/** MessageBody's cards (parts/MessageBody/MessageBody.tsx). */
import { useCallback, useContext, useMemo, useRef } from 'react';
import type { Block } from '@plannotator/ui/types';
import { InlineMarkdown } from '@plannotator/ui/components/InlineMarkdown';
import type { InboxNoteBlock } from '@plannotator/core/inbox-context-notes';
import { ContextNoteChip } from '../../contextNotes/ContextNotes';
import { rangeWord } from '../../contextNotes/model';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import type { IndexedQuestion, QuestionStatus } from '@plannotator/core/question-block';
import { DontAskFooterEnd } from '../../components/DontAsk';
import { TryPrototypeTab } from '../../components/prototypeOptions';
import { prototypePageCount } from '../../prototypes';
import type { MessageBodyProps } from './types';
import { useAcceptedUndo } from '../../useAcceptedUndo';
import { isQuestionAnswerEmpty } from '@plannotator/core/question-block';
import { ARCHIVE_CLOSED_STATUS, closedByArchive } from '../../fileQuestions';
import { UNREAD_STATE } from '../../threadReadable';
import { endedWithoutAnswer } from '../endedElsewhere';

/** An unsent pick's tag on its card (statusLabel). */
// A pick saved and not sent is part of the person's draft (approval "inbox-reply-drafts": "Draft" replaces "Not sent").
const NOT_SENT_STATUS = { label: 'Draft', tone: 'open' } as const;

/** What the body's question cards, action items and context notes draw from the host. */
export function useQuestionCards({
  message,
  projectRoot,
  readOnly,
  movedThread,
  footerFor,
  skipStays,
  answers,
  renderReplacedCard,
  renderReplacesLine,
  renderActions,
  renderRunBlock,
  renderPlan,
  onTryPrototype,
  blocks,
  noteAtLine,
  notesRef,
  refRepo,
}: Pick<MessageBodyProps, 'message' | 'projectRoot' | 'readOnly' | 'movedThread' | 'footerFor' | 'skipStays' | 'answers' | 'renderReplacedCard' | 'renderReplacesLine' | 'renderActions' | 'renderRunBlock' | 'renderPlan' | 'onTryPrototype'> & {
  blocks: Block[];
  noteAtLine: ReadonlyMap<number, InboxNoteBlock>;
  notesRef: { readonly current: MessageBodyProps['contextNotes'] };
  refRepo: { display: string; host?: string } | null;
}) {
  // The host's callbacks are new on every render of the thread. A closure here that React keeps (an effect, a
  // memoized callback, a listener) holds this render's scope, so none names them directly: they are read through
  // refs. Else each message drawn after a re-read pinned that read's whole thread view (#2948, a window left open
  // on a busy thread grew without end).
  const { renderFooter: statusFooter, acceptBehavior, notePick } = useAcceptedUndo(message, readOnly, answers, footerFor);
  // "Don't ask again" (components/DontAsk.tsx, around this body): its Cancel and Add rule take the status's place
  // while its field is open.
  const footerEnd = useContext(DontAskFooterEnd);
  const footerEndRef = useRef(footerEnd);
  footerEndRef.current = footerEnd;
  // An ended card says why under its prompt (statusLabel's `ended`), not again in its foot.
  const endedOf = (question: IndexedQuestion) => endedWithoutAnswer(message.questions?.find((q) => q.key === question.question.key), !!movedThread);
  const renderFooter = useCallback(
    (question: IndexedQuestion) => footerEndRef.current?.(question.question.key) ?? (endedOf(question) ? null : statusFooter(question)),
    [statusFooter, footerEnd, message.questions, movedThread],
  );
  // Replaced questions: the host's Quiet card in place of the answer card, and
  // the newer card's "Replaces …" line. Kept stable across renders.
  const replacedRef = useRef(renderReplacedCard);
  replacedRef.current = renderReplacedCard;
  const replacesRef = useRef(renderReplacesLine);
  replacesRef.current = renderReplacesLine;
  const questionCard = useCallback(
    (question: IndexedQuestion) => replacedRef.current?.(question.question.key, question.number),
    // A new identity when the questions change, so a card that was just replaced redraws.
    [message.questions],
  );
  const belowPrompt = useCallback(
    (question: IndexedQuestion) => replacesRef.current?.(question.question.key) ?? null,
    [message.questions],
  );
  // Action items: one checklist card per run of adjacent `:::action` blocks, in place of
  // the run's first block; the run's other blocks draw nothing (inbox.css hides their empty
  // wrapper). Prose between two blocks ends a run, so each stays where the agent put it.
  // `:::run` and `:::secret` (parts/RunBlocks): the host's card in place of each block.
  const runRef = useRef(renderRunBlock);
  runRef.current = renderRunBlock;
  const planRef = useRef(renderPlan);
  planRef.current = renderPlan;
  const actionsRef = useRef(renderActions);
  actionsRef.current = renderActions;
  const actionRuns = useMemo(() => {
    const runs = new Map<string, { first: boolean; records: InboxQuestion[] }>();
    const draw = actionsRef.current;
    if (!draw) return runs;
    let run: InboxQuestion[] | null = null;
    for (const block of blocks) {
      const record = block.type === 'directive' && block.directiveKind === 'action' ? draw.recordFor(block) : null;
      if (!record) {
        run = null;
        continue;
      }
      const first = run === null;
      if (run === null) run = [];
      run.push(record);
      runs.set(block.id, { first, records: run });
    }
    return runs;
  }, [blocks, message.actions, renderActions !== undefined]);
  const directiveBlock = useCallback(
    (block: Block) => {
      if (block.directiveKind === 'note') {
        const note = noteAtLine.get(block.startLine);
        if (!note) return undefined;
        const open = notesRef.current?.onOpen;
        return (
          <div className="ib-ctxn-msg" data-context-note-block="">
            <ContextNoteChip file={note.file} lines={`${note.side === 'old' ? 'removed ' : ''}${rangeWord([note.lineStart, note.lineEnd])}`} {...(open ? { onOpen: () => open(note) } : {})} />
            <div className="ib-ctxn-msg-t">
              <InlineMarkdown text={note.text} githubRepo={refRepo?.display} repoHost={refRepo?.host} />
            </div>
          </div>
        );
      }
      if (block.directiveKind === 'run' || block.directiveKind === 'secret') return runRef.current?.(block);
      // An agent's plan (plan/PlanCard.tsx): its card, or its text when the block is not the message's plan.
      if (block.directiveKind === 'plan') return planRef.current?.(block);
      if (block.directiveKind !== 'action') return undefined;
      const run = actionRuns.get(block.id);
      if (!run) return undefined;
      return run.first ? actionsRef.current?.render(run.records) : null;
    },
    [actionRuns, noteAtLine, refRepo],
  );

  // The whole card, per question: only an open or picked question can be
  // answered. A sent one, one a Mark read or the archive closed, and a
  // replaced one draw read-only (no ticks, no Accept recommended, no Skip),
  // even while another question in the same message is still open. The store
  // would take a new pick on a sent question (it goes back to picked), but the
  // window does not offer it (adr/implementation/inbox-thread-state.md, Pick).
  // "Try prototype" (approval "inbox-question-tradeoffs"): a tab hanging from the right end of the options' tray, on a
  // question with a page to try (an attached HTML file, or an app the send checked).
  const tryRef = useRef(onTryPrototype);
  tryRef.current = onTryPrototype;
  const afterChoices = useCallback(
    (indexed: IndexedQuestion) => {
      // "Try prototypes" when the window steps between several options' pages.
      const pages = prototypePageCount(indexed.question, message, projectRoot);
      return pages > 0 ? <TryPrototypeTab pages={pages} onOpen={() => tryRef.current?.(indexed.question.key)} /> : null;
    },
    [message, projectRoot],
  );

  const answerLocked = useCallback(
    (question: IndexedQuestion) => {
      // A message whose questions take no answers now (all sent, none, or closed): every card locked.
      if (readOnly) return true;
      const wire = message.questions?.find((q) => q.key === question.question.key);
      // Its record cannot be told (threadReadable.ts): nothing says what the Inbox holds for it.
      if (!wire) return (message.questions?.length ?? 0) > 0;
      return wire.state !== 'open' && wire.state !== 'picked' && !(skipStays && inboxSkipUntold(wire));
    },
    [message.questions, readOnly, skipStays],
  );

  // A pick not sent yet tags its card "Draft", not "Answered" (the footer says when it was picked);
  // a sent answer, and a question a Mark read closed, keep the card's own tag. One the archive of a moved thread closed reads "Closed",
  // never the "Open" its missing answer would give it (a pick saved before the archive does not make it "Draft").
  const statusLabel = useCallback(
    (question: IndexedQuestion, status: QuestionStatus) => {
      const wire = message.questions?.find((q) => q.key === question.question.key);
      const ended = endedOf(question);
      if ((movedThread || wire?.stand_in?.settled) && closedByArchive(wire)) return { ...ARCHIVE_CLOSED_STATUS, ended };
      if (ended) return { label: 'Skipped', tone: 'skip' as const, ended };
      // Answered, with nothing of the answer that reads (threadReadable.ts): never "Open".
      const answered = status === 'answered' || status === 'skipped' || (!!wire?.answer && isQuestionAnswerEmpty(wire.answer));
      if (!answered || !wire) return undefined;
      if (wire.state === 'open' || wire.state === 'picked' || (wire.state === UNREAD_STATE && status !== 'skipped')) return NOT_SENT_STATUS;
      return status === 'answered' || status === 'skipped' ? undefined : { label: 'Answered', tone: 'ok' as const };
    },
    [message.questions, movedThread],
  );
  return { renderFooter, acceptBehavior, notePick, questionCard, belowPrompt, directiveBlock, afterChoices, answerLocked, statusLabel };
}
