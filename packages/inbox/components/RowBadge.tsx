/**
 * What waits on the person at a list row's end (approvals "inbox-row-badges", 2026-10-25; "inbox-question-mark",
 * 2026-11-08): the open questions and the open action items, in one of three steps (`WaitStep`): open, holding up work,
 * stopped on you. The face draws "99+", the hidden words keep the exact count. Its card is OpenCard.tsx; a phone draws
 * the marks alone.
 */
import type { ReactElement, ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { INBOX_SECTIONS } from '@plannotator/core/inbox-types';
import { formatCount, plural } from '../format';
import { Icon } from '../icons';
import { Tip } from './Tip';
import { RowTip } from './RowTip';

/** The row is blocked on the person: Stopped on you or Holding up work (its marks fill, its card opens). */
export function rowHasBadge(row: InboxListRow): boolean {
  return row.section === 'stopped' || row.section === 'holding';
}

/** The card's title, and a wide row's words beside its marks: "Stopped", "Holds up 3". */
export function badgeWords(row: InboxListRow): string | null {
  if (row.section === 'stopped') return 'Stopped';
  if (row.section === 'holding') return `Holds up ${row.questions.holds_up.length}`;
  return null;
}

/** "the admin retry view." → "The admin retry view" */
export function tidyWaitText(text: string): string {
  const t = text.trim().replace(/(?<![.;,])[.;,]+$/, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The words for a stopped row that names no reason (an older Inbox, or a `Stopped:` the agent left empty). */
export const STOPPED_FALLBACK = 'The agent cannot go on until you answer';

/** The row's open action items: never more than its open count. */
export function rowActionCount(row: InboxListRow): number {
  return Math.max(0, Math.min(row.questions.actions ?? 0, row.questions.open));
}

/** Past this, a row's open counts draw "99+": both at full length would run out of their column. */
export const SHOWN_COUNT_MAX = 99;

/** The number a row's open count draws: "12", or "99+" past 99. The exact count stays in its words and tooltip. */
export function shownCount(n: number): string {
  return n > SHOWN_COUNT_MAX ? `${SHOWN_COUNT_MAX}+` : formatCount(n);
}

/** The action count's words, its accessible name and tooltip: "1 action to do", "2 actions to do". */
export function actionCountWords(n: number): string {
  return `${formatCount(n)} action${n === 1 ? '' : 's'} to do`;
}

/**
 * A mark's fill step (approval "inbox-question-mark", Take 3): `open` waits on the person and holds nothing up;
 * `hold` holds up work (the amber tint pill); `stop` stops the agent (the red tint pill).
 */
export type WaitStep = 'open' | 'hold' | 'stop';

export const STEP_RANK: Record<WaitStep, number> = { open: 0, hold: 1, stop: 2 };
const higher = (a: WaitStep, b: WaitStep): WaitStep => (STEP_RANK[b] > STEP_RANK[a] ? b : a);

/** What the row's two marks draw: each one's number and fill step. A number under one draws no mark. */
export interface RowMarks {
  /** Open questions, action items left out. */
  questions: number;
  question: WaitStep;
  /** Open action items; with none open, those done in the reply draft and not sent that still stop or hold work. */
  actions: number;
  action: WaitStep;
}

/**
 * Each mark's step, from the row's `waits` (a question's or an action item's own `Stopped:` and `Holds up:`), so an
 * action item that holds up work fills the action box even when no question does. The row's state always shows on a
 * mark: when its `waits` do not carry it (an older Inbox sends none; they are capped; a Done or Can't do it still in
 * the reply draft keeps the agent stopped), it goes on the question mark, else on the action box.
 */
export function rowMarks(row: InboxListRow): RowMarks {
  let actions = rowActionCount(row);
  const questions = row.questions.open - actions;
  let question: WaitStep = 'open';
  let action: WaitStep = 'open';
  if (!rowHasBadge(row)) return { questions, question, actions, action };
  for (const w of row.waits ?? []) {
    const step: WaitStep = w.stopped !== null ? 'stop' : w.holds_up.length > 0 ? 'hold' : 'open';
    if (w.key.startsWith('a-')) action = higher(action, step);
    else question = higher(question, step);
  }
  const level: WaitStep = row.section === 'stopped' ? 'stop' : 'hold';
  if (STEP_RANK[higher(question, action)] < STEP_RANK[level]) {
    if (questions > 0) question = level;
    else {
      // Nothing open carries it: a staged Done or Can't do it (the reply not sent yet) is what stops the agent.
      if (actions < 1) actions = Math.max(1, row.questions.staged ?? 0);
      action = level;
    }
  }
  return { questions, question: questions > 0 ? question : 'open', actions, action: actions > 0 ? action : 'open' };
}

/** A filled step's words before the count: the section's own label, so the band and the mark say the same thing. */
function stepHead(step: WaitStep): string | null {
  if (step === 'open') return null;
  return INBOX_SECTIONS.find((s) => s.id === (step === 'stop' ? 'stopped' : 'holding'))!.label;
}

/** The question mark's words, its accessible name and tooltip: "3 questions", "Holding up work: 5 questions". */
export function questionMarkWords(n: number, step: WaitStep, files = 0): string {
  // A file the agent asked to approve counts on the mark as an open question does, and is named apart.
  const all = [...(n > 0 || files < 1 ? [plural(n, 'question')] : []), ...(files > 0 ? [`${files} ${files === 1 ? 'file' : 'files'} to approve`] : [])].join(', ');
  const head = stepHead(step);
  return head ? `${head}: ${all}` : all;
}

/** The action box's words: "2 actions to do" (open, as before), "Stopped on you: 1 action item". */
export function actionMarkWords(n: number, step: WaitStep): string {
  const head = stepHead(step);
  return head ? `${head}: ${plural(n, 'action item')}` : actionCountWords(n);
}

/**
 * A mark's props: a row's (its marks read from it), or marks with no row (the Agents view's folded agent: its rows'
 * marks added up, so no one thread's details).
 */
type MarkProps = ({ row: InboxListRow; marks?: RowMarks } | { row?: undefined; marks: RowMarks }) & { tip?: boolean; card?: ReactNode; open?: boolean };

/** A mark's tooltip: the row's card (`card`; it opens with the row's keyboard focus through `open`), else its words. */
function markTip(mark: ReactElement, words: string, tip: boolean, card: ReactNode | undefined, open: boolean): ReactNode {
  if (!tip) return mark;
  return (
    <RowTip content={card ?? words} open={card ? open : undefined}>
      {mark}
    </RowTip>
  );
}

/**
 * The open questions' mark, `?N` (approval "inbox-row-action-icon", Q3; "inbox-question-mark"): a speech bubble with
 * a "?" (Lucide's message-circle-question-mark) right next to its number. Open, it is quiet text with no pill, as
 * before; holding up work or stopped, the same face in today's amber or red tint pill. Its words for a screen reader
 * and, without a `card`, its tooltip. Nothing under one open question.
 */
export function QuestionMark({ row, marks: given, tip = false, card, open = false }: MarkProps) {
  const marks = given ?? rowMarks(row!);
  const n = marks.questions;
  if (n < 1) return null;
  const step = marks.question;
  const files = row ? Math.min(n, row.questions.approvals ?? 0) : 0;
  const words = questionMarkWords(n - files, step, files);
  const mark = (
    <span className={step === 'open' ? 'ib-c ib-qn' : `ib-badge ib-bicon ib-qn ib-b-${step}`} data-open-count={n} data-wait-step={step}>
      <Icon name="questionBubble" size={14} className="ib-qbub" />
      <span className="ib-bn" aria-hidden="true">
        {shownCount(n)}
      </span>
      {/* Spaced, so the row's name never runs it into the words beside it. */}
      <span className="ib-sr">{` ${words} `}</span>
    </span>
  );
  return markTip(mark, words, tip, card, open);
}

/**
 * The open action items' box (approval "inbox-row-action-icon", A2 "Empty box", 2026-10-29; "inbox-question-mark"):
 * the action checklist card's box with its tick taken out ("still to do") and the number, in a pill of the badge's
 * shape. Open, a neutral fill and the text colour, as before; holding up work or stopped, today's amber or red tint
 * pill, so a thread stopped only by an action item says so here. Its words ("2 actions to do", "Stopped on you: 1
 * action item") are visually hidden text and, with `tip`, the tooltip when it has no `card` (a phone has
 * none). Nothing when no action item is open.
 */
export function ActionBadge({ row, marks: given, tip = false, card, open = false }: MarkProps) {
  const marks = given ?? rowMarks(row!);
  const n = marks.actions;
  if (n < 1) return null;
  const step = marks.action;
  const words = actionMarkWords(n, step);
  const badge = (
    <span className={`ib-badge ib-bicon ${step === 'open' ? 'ib-b-act' : `ib-b-actstep ib-b-${step}`}`} data-action-count={n} data-wait-step={step}>
      <Icon name="todoOpen" size={14} />
      <span className="ib-bn" aria-hidden="true">
        {shownCount(n)}
      </span>
      {/* Spaced, so the row's name never runs it into the badge's words or the question count's. */}
      <span className="ib-sr">{` ${words} `}</span>
    </span>
  );
  return markTip(badge, words, tip, card, open);
}

/** What a blocked row says, or nothing: "Stopped" or "Holds up 3". `card`: hovering it opens the row's card too, as the marks do. */
export function WaitWords({ row, card, open = false }: { row: InboxListRow; card?: ReactNode; open?: boolean }) {
  const words = badgeWords(row);
  if (!words) return null;
  const stopped = row.section === 'stopped';
  // Visual only: the marks' words and the row's description already say it to a screen reader.
  const cell = (
    <span className={`ib-bwords ${stopped ? 'ib-bw-stop' : 'ib-bw-hold'}`} data-wait-words={stopped ? 'stopped' : 'holds'} aria-hidden="true">
      {words}
    </span>
  );
  if (!card) return cell;
  return (
    <Tip content={card} open={open}>
      {cell}
    </Tip>
  );
}
