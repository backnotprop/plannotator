import { Fragment, useId, useState } from 'react';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxActionOutcome } from '@plannotator/core/inbox-types';
import { plural } from '../format';
import { Icon } from '../icons';
import { pickWords, type JumpTarget } from './ReplacedQuestion';
import { Tip } from './Tip';

/** One answer the reply carries: a pick saved (or being saved) on a card. */
export interface DraftAnswer {
  /** `<message id>/<key>`. */
  id: string;
  messageId: string;
  key: string;
  /** The question's number in its message (Q1, Q2…), as the reply's answers section numbers it. */
  number: number;
  prompt: string;
  /** The answer's words: the pick, Other, the text, a note. */
  answer: string;
  /** The asking message as a group heading shows it ("Claude Code's message, 2:58 PM"): used when answers span several messages. */
  messageName: string;
  /**
   * The attached file the question was asked in (issue #2828), absent for the message's body: its answers are a
   * group of their own ("plan.md in Claude Code's message, 2:58 PM", `messageName`), as the file numbers its own cards.
   */
  fileId?: string;
}

/** The answer's words as the reply box lists them: the card's "Your pick" words, then a note. */
export function draftAnswerWords(answer: QuestionAnswer): string {
  const words = pickWords(answer) || (answer.unread ? 'Answered' : '');
  const note = answer.note?.trim();
  if (!note) return words;
  return words ? `${words} · Note: ${note}` : `Note: ${note}`;
}

/**
 * A coordinator's box on a phone (the owner: "Input is absolutely abismal on mobile too"): two or more rows stand
 * behind one line that opens them, its arrow at the right end, so they never take the room to type. Pressing it
 * leaves the field's focus (and so the keyboard) where it is.
 */
function useRowsLine(compact: boolean | undefined, count: number, words: string) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const folds = !!compact && count > 1;
  return {
    listId: folds ? listId : undefined,
    hidden: folds && !open ? true : undefined,
    line: folds ? (
      <button type="button" className="ib-ranswers-line" aria-expanded={open} aria-controls={listId} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        <span>{words}</span>
        <Icon name={open ? 'fold' : 'unfold'} size={14} />
      </button>
    ) : null,
  };
}

/**
 * What the reply carries besides the words (the owner: "When i edit a reply,
 * and then add new answers... do they get added to the reply? Because I dont
 * see them"): every answer picked on the cards, listed live inside the reply
 * box, one row each ("Q2 Should overdue invoices sort to the top? → Yes").
 * A pick made while the box is open shows at once. A row takes the person to
 * its card. The answers are never written into the words: the Send carries
 * them under "Answers to your questions".
 */
export function ReplyAnswers({ answers, onJump, compact, chat }: { answers: readonly DraftAnswer[]; onJump: (target: JumpTarget) => void; compact?: boolean; chat?: boolean }) {
  const headingId = useId();
  const rows = useRowsLine(compact, answers.length, `${plural(answers.length, 'answer')} go with this reply`);
  // A coordinator's box on a computer: past three, the rest stand behind one line under them.
  const [all, setAll] = useState(false);
  const foldId = useId();
  const cut = chat && !compact && answers.length > 3 ? 3 : 0;
  const shown = cut && !all ? new Set(answers.slice(0, cut).map((a) => a.id)) : null;
  // Answers to several messages go as one reply each, and each message numbers its own
  // questions (Q1 twice): the rows are grouped under the message they answer.
  // A file's questions (issue #2828) are a group of their own in their message's reply.
  const groups: { id: string; messageId: string; name: string; rows: DraftAnswer[] }[] = [];
  for (const a of answers) {
    const last = groups.at(-1);
    const id = `${a.messageId}/${a.fileId ?? ''}`;
    if (last && last.id === id) last.rows.push(a);
    else groups.push({ id, messageId: a.messageId, name: a.messageName, rows: [a] });
  }
  const several = groups.length > 1;
  // One reply per asking message: a message's file is in the same reply.
  const where = new Set(groups.map((g) => g.messageId)).size > 1 ? 'your replies' : 'this reply';
  const heading = answers.length === 1 ? `Your answer goes with ${where}` : `Your ${plural(answers.length, 'answer')} go with ${where}`;
  const row = (a: DraftAnswer) => (
    <li key={a.id}>
      <button
        type="button"
        className="ib-ranswer"
        data-reply-answer={a.id}
        aria-label={`Q${a.number}, ${a.prompt}: ${a.answer}.${several ? ` ${a.messageName}.` : ''} Show the question.`}
        onClick={() => onJump({ kind: 'question', messageId: a.messageId, key: a.key })}
      >
        <span className="ib-ranswer-n">Q{a.number}</span>{' '}
        <Tip content={a.prompt} cut>
          <span className="ib-ranswer-p">{a.prompt}</span>
        </Tip>{' '}
        <Tip content={a.answer} cut>
          <span className="ib-ranswer-a">{a.answer}</span>
        </Tip>
      </button>
    </li>
  );
  return (
    <div className="ib-ranswers" data-reply-answers="" role="group" {...(chat ? { 'aria-label': `${plural(answers.length, 'answer')} ready to send` } : { 'aria-labelledby': headingId })}>
      {!chat && (
        <p className="ib-ranswers-h" id={headingId}>
          <Icon name="check" size={13} />
          {heading}
        </p>
      )}
      {rows.line}
      <ul className="ib-ranswers-l" id={rows.listId ?? (cut ? foldId : undefined)} hidden={rows.hidden}>
        {several
          ? groups.map((g) => (
              <Fragment key={g.id}>
                <li className="ib-ranswers-g" data-reply-answers-group={g.messageId} aria-hidden="true">
                  {g.name}
                </li>
                {g.rows.filter((a) => !shown || shown.has(a.id)).map(row)}
              </Fragment>
            ))
          : answers.filter((a) => !shown || shown.has(a.id)).map(row)}
      </ul>
      {cut > 0 && (
        <button type="button" className="ib-ranswers-line" data-reply-answers-more="" aria-expanded={all} aria-controls={foldId} onMouseDown={(e) => e.preventDefault()} onClick={() => setAll(!all)}>
          <span>{all ? 'Show fewer' : `${answers.length - cut} more`}</span>
          <Icon name={all ? 'fold' : 'unfold'} size={14} />
        </button>
      )}
    </div>
  );
}

/**
 * The action items a reply carries (their Done or Can't do it waits in the
 * draft), one row each, approval "inbox-action-items-in-reply": "A1 Approve
 * the production deploy on Vercel → Done · Note: …", in the reply box ("Your
 * action item goes with this reply"). The rows use the answers' own look. One
 * the agent saw done itself carries the person's note: "Seen done · Note: …"
 * (a Can't do it they had marked: "Seen done · Your reason: …"). A sent
 * reply's action items are rows of its quiet list (parts/SentFeedback), in the
 * same words (`actionRowWords`).
 */
export interface ActionRow {
  id: string;
  messageId: string;
  number: number;
  prompt: string;
  /** The person's mark. */
  outcome: InboxActionOutcome;
  note: string | null;
  /** The agent saw it done itself; the person's note is what goes. */
  seen?: boolean;
}

export function actionRowWords(a: Pick<ActionRow, 'outcome' | 'note' | 'seen'>): string {
  if (a.seen) return a.note ? `Seen done · ${a.outcome === 'cant' ? 'Your reason' : 'Note'}: ${a.note}` : 'Seen done';
  if (a.outcome === 'cant') return `Can't do it${a.note ? `: ${a.note}` : ''}`;
  const word = a.outcome === 'skip' ? 'Skipped' : 'Done';
  return a.note ? `${word} · Note: ${a.note}` : word;
}

export function ReplyActions({ actions, onJump, compact }: { actions: readonly ActionRow[]; onJump?: (target: JumpTarget) => void; compact?: boolean }) {
  const headingId = useId();
  const rows = useRowsLine(compact, actions.length, `${plural(actions.length, 'action item')} go with this reply`);
  if (actions.length === 0) return null;
  const heading = actions.length === 1 ? 'Your action item goes with this reply' : `Your ${plural(actions.length, 'action item')} go with this reply`;
  const inner = (a: ActionRow) => (
    <>
      <span className="ib-ranswer-n">A{a.number}</span>{' '}
      <Tip content={a.prompt} cut>
        <span className="ib-ranswer-p">{a.prompt}</span>
      </Tip>{' '}
      <Tip content={actionRowWords(a)} cut>
        <span className="ib-ranswer-a" data-action-row-outcome={a.outcome}>
          {actionRowWords(a)}
        </span>
      </Tip>
    </>
  );
  return (
    <div className="ib-ranswers" data-reply-actions="draft" role="group" aria-labelledby={headingId}>
      <p className="ib-ranswers-h" id={headingId}>
        <Icon name="check" size={13} />
        {heading}
      </p>
      {rows.line}
      <ul className="ib-ranswers-l" id={rows.listId} hidden={rows.hidden}>
        {actions.map((a) => (
          <li key={a.id}>
            {onJump ? (
              <button
                type="button"
                className="ib-ranswer"
                aria-label={`A${a.number}, ${a.prompt}: ${actionRowWords(a)}. Show the action item.`}
                onClick={() => onJump({ kind: 'message', messageId: a.messageId })}
              >
                {inner(a)}
              </button>
            ) : (
              <div className="ib-ranswer" role="group" aria-label={`A${a.number}, ${a.prompt}: ${actionRowWords(a)}.`}>
                {inner(a)}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
