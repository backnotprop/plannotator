/**
 * A coordinator's one row in the Inbox list (listFold.ts; docs/agent-guides/inbox-coordinator.md, "The list's folded
 * rows"). It reads as a thread's row of the same shape (wide, three-line, phone): its face and "Coordinator" where a row
 * has its project, its name where a row has its title (bold while a thread under it is unread), then what is inside, as
 * icon and words, only the counts that are not zero ("1 needs you · 1 stuck · 7 threads"), its newest thread's time
 * and a chevron. It is a button that folds and unfolds in place (`aria-expanded`); its threads are the list's own rows,
 * drawn after it. In the window's main bundle: the face is the still one message heads draw (CoordinatorStillFace.tsx).
 */
import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { RowTime } from '../components/rowParts';
import { rowTimeIso } from '../rowDelivery';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { StillFace, useChatAgent } from './CoordinatorStillFace';
import { coordinatorName } from './coordinatorName';
import { useCoordinatorLines } from './useCoordinatorLines';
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

function Inside({ group }: { group: FoldGroup }) {
  const lines = useCoordinatorLines(group.coordinator);
  // Stuck as the coordinator's own list reads it (coordinator-groups.ts), among the threads under this row; a thread
  // that waits on the person's answer is counted as needing them, never twice.
  const stuck = useMemo(() => {
    const ids = new Set(group.rows.map((row) => row.thread_id));
    return lines.lines.filter((line) => ids.has(line.id) && line.place.group === 'stuck' && !waitsOnAnswer(line.row)).length;
  }, [lines, group.rows]);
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

export function CoordinatorFoldRow({ group, shape, relative, pinColumn, onToggle }: { group: FoldGroup; shape: FoldShape; relative: boolean; pinColumn: boolean; onToggle: () => void }) {
  const { coordinator, rows, open } = group;
  const list = useListModel(useQueryClient());
  const sections = list?.sections;
  const chat = useMemo(() => (sections ? gridRows(sections).find((row) => row.thread_id === coordinator.thread_id) : undefined), [sections, coordinator.thread_id]);
  const agent = useChatAgent(coordinator.thread_id);
  const name = coordinatorName(coordinator, chat) || 'Coordinator';
  const unread = rows.some((row) => row.unread && row.section !== 'sent');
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
  const props = {
    type: 'button' as const,
    'data-co-fold': coordinator.id,
    'aria-expanded': open,
    onClick: onToggle,
  };
  if (shape === 'wide')
    return (
      <button {...props} className={`ib-row ib-cofold${unread ? ' ib-u' : ''}`}>
        {lead}
        <span className="ib-subj">
          {title}
          <Inside group={group} />
        </span>
        <span className="ib-cw" />
        <span className="ib-bcol" />
        {pinColumn && <span className="ib-cpin" />}
        <span className="ib-cq ib-cofold-end">{chevron}</span>
        {time}
      </button>
    );
  if (shape === 'phone')
    return (
      <button {...props} className={`ib-mrow ib-cofold${unread ? ' ib-u' : ''}`}>
        <span className="ib-m1">
          {lead}
          {time}
        </span>
        <span className="ib-m2 ib-cofold-l2">
          {title}
          {chevron}
        </span>
        <span className="ib-m3">
          <Inside group={group} />
        </span>
      </button>
    );
  return (
    <button {...props} className={`ib-nrow ib-cofold${unread ? ' ib-u' : ''}`}>
      <div className="ib-l1">
        {lead}
        {time}
      </div>
      <div className="ib-l2 ib-cofold-l2">
        {title}
        {chevron}
      </div>
      <div className="ib-l3">
        <Inside group={group} />
      </div>
    </button>
  );
}
