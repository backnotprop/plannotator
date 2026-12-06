/**
 * A coordinator's one row in the Inbox list (listFold.ts; docs/agent-guides/inbox-coordinator.md, "The list's folded
 * rows"). It reads as a thread's row of the same shape (wide, three-line, phone): its face and "Coordinator" where a row
 * has its project, its name where a row has its title (bold while a thread under it is unread), then what is inside, as
 * icon and words, only the counts that are not zero ("1 needs you · 1 stuck · 7 threads"), its newest thread's time
 * and a chevron. It is a button that folds and unfolds in place (`aria-expanded`); its threads are the list's own rows,
 * drawn after it. In the window's main bundle: the face is the still one message heads draw (CoordinatorStillFace.tsx).
 */
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';
import { RowTime } from '../components/rowParts';
import { rowTimeIso } from '../rowDelivery';
import { StillFace, useChatAgent } from './CoordinatorStillFace';
import { coordinatorName } from './coordinatorName';
import { useFoldFacts } from './foldFacts';
import { foldIndentCss } from './foldIndent';
import { waitsOnAnswer, type FoldGroup } from './listFold';

export type FoldShape = 'wide' | 'narrow' | 'phone';

/** What is inside, in order, the counts that are not zero; the threads always (a row has one at least). */
export function foldCounts(needs: number, stuck: number, threads: number): { kind: 'needs' | 'stuck' | 'threads'; words: string }[] {
  const out: { kind: 'needs' | 'stuck' | 'threads'; words: string }[] = [];
  if (needs > 0) out.push({ kind: 'needs', words: `${needs} needs you` });
  if (stuck > 0) out.push({ kind: 'stuck', words: `${stuck} stuck` });
  out.push({ kind: 'threads', words: `${threads} ${threads === 1 ? 'thread' : 'threads'}` });
  return out;
}

function Inside({ group, stuck }: { group: FoldGroup; stuck: number }) {
  const counts = foldCounts(group.needs, stuck, group.rows.length);
  return (
    <span className="ib-pv ib-cofold-in" data-co-fold-in="">
      {counts.map((count, i) => (
        <span key={count.kind} className="ib-cofold-c" data-co-fold-count={count.kind}>
          {i > 0 && <span className="ib-cofold-dot" aria-hidden="true">·</span>}
          {count.kind === 'needs' && <Icon name="question" size={14} />}
          {count.kind === 'stuck' && <Icon name="xCircle" size={14} />}
          {count.words}
        </span>
      ))}
    </span>
  );
}

const newestOf = (rows: readonly InboxListRow[]) => rows.reduce((a, b) => (Date.parse(rowTimeIso(b)) > Date.parse(rowTimeIso(a)) ? b : a));

/** The row's id among its group's rows (phoneRowMount.tsx's runs): `data-run-id`, never a thread's. */
export const foldRunId = (coordinator: Pick<InboxCoordinator, 'id'>) => `co:${coordinator.id}`;

/** How the list draws its rows now: the shape, the time's look, the pin's column, Compact rows. */
export interface FoldLook {
  shape: FoldShape;
  relative: boolean;
  pinColumn: boolean;
  compact: boolean;
}

export function CoordinatorFoldRow({ group, shape, relative, pinColumn, compact, selected, onToggle }: FoldLook & { group: FoldGroup; selected: string | null; onToggle: () => void }) {
  const { coordinator, rows, open } = group;
  const { chat, stuck } = useFoldFacts(group);
  const agent = useChatAgent(coordinator.thread_id);
  const name = coordinatorName(coordinator, chat) || 'Coordinator';
  const unread = rows.some((row) => row.unread && row.section !== 'sent');
  // Folded over the open thread (not one that waits on the person's answer: that one is drawn on its own too), it
  // carries the open look, and J K step from it as from that thread (`data-co-open`, phoneRowMount.tsx `listRowOrder`).
  const holds = !open && selected !== null && rows.some((row) => row.thread_id === selected && !waitsOnAnswer(row)) ? selected : null;
  const look = `${unread ? ' ib-u' : ''}${holds && shape !== 'phone' ? ' ib-sel' : ''}`;
  const face = (
    <span className="ib-cofold-face" aria-hidden="true">
      <StillFace agent={agent} host={null} />
    </span>
  );
  const lead = (
    <span className="ib-from ib-lead">
      {face}
      <span className="ib-p">Coordinator</span>
    </span>
  );
  const time = (
    <span className="ib-t">
      <RowTime row={newestOf(rows)} relative={relative} />
    </span>
  );
  const chevron = <Icon name={open ? 'chevD' : 'chevR'} size={16} className="ib-cofold-chev" />;
  const title = (
    <span className="ib-title ib-cofold-name" dir="auto">
      {name}
    </span>
  );
  const inside = <Inside group={group} stuck={stuck} />;
  // Unfolded, its threads sit a little in from it, so it is clear where they end (foldIndent.ts).
  const indent = open ? <style data-co-indent="">{foldIndentCss(rows.map((row) => row.thread_id))}</style> : null;
  // Its id in its group's run, on the element straight in the group (a phone's list finds its last drawn row by it).
  const run = { 'data-run-id': foldRunId(coordinator), 'data-co-open': holds ?? undefined };
  const props = {
    type: 'button' as const,
    'data-co-fold': coordinator.id,
    'aria-expanded': open,
    // A phone's rows have no open look (the thread covers the list).
    'aria-current': holds && shape !== 'phone' ? ('true' as const) : undefined,
    onClick: onToggle,
  };
  if (shape === 'phone')
    return (
      <button {...props} {...run} className={`ib-mrow ib-cofold${look}`}>
        <span className="ib-m1">
          {lead}
          {compact && title}
          {compact && chevron}
          {time}
        </span>
        {!compact && (
          <span className="ib-m2 ib-cofold-l2">
            {title}
            {chevron}
          </span>
        )}
        <span className="ib-m3">{inside}</span>
        {indent}
      </button>
    );
  // A computer's row sits in the wrapper every row has (`.ib-rw`: the card under it, drawn only when on screen).
  return (
    <div className="ib-rw" {...run}>
      {shape === 'wide' ? (
        <button {...props} className={`ib-row ib-cofold${look}`}>
          {lead}
          <span className="ib-subj">
            {title}
            {inside}
          </span>
          <span className="ib-cw" />
          <span className="ib-bcol" />
          {pinColumn && <span className="ib-cpin" />}
          <span className="ib-cq ib-cofold-end">{chevron}</span>
          {time}
        </button>
      ) : (
        <button {...props} className={`ib-nrow ib-cofold${look}`}>
          {/* Compact rows: the name joins line 1, before the time, as a thread's title does. */}
          <div className="ib-l1">
            {lead}
            {compact && title}
            {compact && chevron}
            {time}
          </div>
          {!compact && (
            <div className="ib-l2 ib-cofold-l2">
              {title}
              {chevron}
            </div>
          )}
          <div className="ib-l3">{inside}</div>
        </button>
      )}
      {indent}
    </div>
  );
}
