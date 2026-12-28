/**
 * A row of the Priority view: its place, the agents and the project, the title, why an agent ranked it, and at the
 * right end the arrow that opens its details in the list. The rest is a list row's: a `data-thread-id` button in a
 * `.ib-rw[data-row]` (a click opens the thread; keys, the row menu, hover actions, a phone's swipe and long press find it).
 */
import { createContext, useContext, useId, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { IconCheckbox, IconCheckCircle, IconChevronSm, IconComment, IconPeople } from '@pierre/icons';
import type { InboxListGroupId, InboxListRow } from '@plannotator/core/inbox-types';
import { LeadLine } from '../components/LeadLine';
import { PickBox, PickMark } from '../components/PickBar';
import { rowHasBadge } from '../components/RowBadge';
import { useRowDragA11y } from '../components/RowMenu';
import { BadgeWords, cardOf, ClipText, OpenCounts, rowHasCard, RowTime, RowTitle, RowWithAction, StepsCount, titleOf } from '../components/rowParts';
import { useKeyboardFocus } from '../components/useKeyboardFocus';
import { HostMark } from '../icons';
import { tintProps } from '../parts/RowTint';
import { relativeTime, useRelativeClock } from '../relativeTime';
import { rowLabel } from '../scheduled/rowLook';
import { notePressPointer, pressRow } from '../starPress';
import { blockedWords, refCount, type PriorityInfo, type PriorityRef } from './model';

export interface PriorityRowProps {
  row: InboxListRow;
  info: PriorityInfo;
  project: string;
  place?: string;
  away: boolean;
  drawn: InboxListGroupId;
  phone: boolean;
  filtered: boolean;
  selected: boolean;
  lit: boolean;
  relative: boolean;
  menu: boolean;
  keys?: string;
  tint?: string;
  picking: boolean;
  picked: boolean;
  onPick?: (row: InboxListRow, event: ReactMouseEvent) => void;
  onOpen: (row: InboxListRow) => void;
  onMarkRead?: (row: InboxListRow) => void;
  onMarkUnread?: (row: InboxListRow) => void;
  onSendNow?: (row: InboxListRow) => void;
}

function Waiting({ since }: { since: string }) {
  const age = relativeTime(since, useRelativeClock(true));
  return <>{age === 'now' ? 'Waiting' : `Waiting ${age}`}</>;
}

function Reason({ info }: { info: PriorityInfo }) {
  return (
    <div className="ib-l3 ib-rk-why" data-tone={info.tone} data-priority-reason="">
      <span className="ib-rk-lead">{info.lead ?? <Waiting since={info.since} />}</span>
      {info.rest && (
        <>
          <span className="ib-rk-dot" aria-hidden="true">
            ·
          </span>
          <ClipText className="ib-rk-rest" text={info.rest} />
        </>
      )}
    </div>
  );
}

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

function Named({ refs }: { refs: readonly PriorityRef[] }) {
  return (
    <span className="ib-rk-chips">
      {refs.map((ref, i) => (
        <span key={i} className="ib-rk-chip">
          {ref.kind === 'agent' && <HostMark host={ref.host ?? null} tip={false} />}
          <span dir="auto">{ref.name ?? (ref.kind === 'decision' ? 'A decision' : 'A thread')}</span>
        </span>
      ))}
    </span>
  );
}

function Unblocks({ info }: { info: PriorityInfo }) {
  const { blocks } = info;
  if (blocks.length === 0) return <span className="ib-rk-none">Nothing named</span>;
  const agents = blocks.filter((ref) => ref.kind === 'agent');
  const work = blocks.filter((ref) => ref.kind === 'work');
  const named = agents.length > 0 ? agents : work;
  const threads = refCount(blocks, 'thread');
  const decisions = refCount(blocks, 'decision');
  const works = agents.length > 0 ? work.length : 0;
  return (
    <>
      {named.length > 0 && (
        <div className="ib-rk-card" data-tone={info.tone}>
          {agents.length > 0 && <IconPeople size={16} aria-hidden />}
          <span className="ib-rk-card-l">Blocks {agents.length > 0 ? `${agents.length} other ${agents.length === 1 ? 'agent' : 'agents'}` : blockedWords(work)}</span>
          <Named refs={named} />
        </div>
      )}
      {works > 0 && <Named refs={work} />}
      {threads + decisions > 0 && (
        <div className="ib-rk-counts">
          {threads > 0 && (
            <span>
              <IconComment size={14} aria-hidden /> {threads} {threads === 1 ? 'thread' : 'threads'}
            </span>
          )}
          {threads > 0 && decisions > 0 && <span aria-hidden="true">·</span>}
          {decisions > 0 && (
            <span>
              <IconCheckbox size={14} aria-hidden /> {decisions} {decisions === 1 ? 'decision' : 'decisions'}
            </span>
          )}
        </div>
      )}
    </>
  );
}

function WhyHere({ info }: { info: PriorityInfo }) {
  const age = relativeTime(info.since, useRelativeClock(true));
  return (
    <p>
      Ranked <b>#{info.place}</b>.{' '}
      {info.why ? sentence(upper(info.why)) : info.added ? '' : age === 'now' ? 'It asked just now.' : `It has waited since ${age.length > 3 ? age : `${age} ago`}.`}
      {info.added && `${info.why ? ' ' : ''}You added this thread.`}
      {info.above && ` Just above it, “${info.above.title}”: ${sentence(lower(info.above.lead))}`}
    </p>
  );
}

function Details({ id, info }: { id: string; info: PriorityInfo }) {
  return (
    <dl id={id} className="ib-rk-more" data-priority-details="">
      <dt>Why here</dt>
      <dd>
        <WhyHere info={info} />
      </dd>
      <dt>Unblocks</dt>
      <dd>
        <Unblocks info={info} />
      </dd>
      <dt>Blocked by</dt>
      <dd>
        {info.blockedBy.length > 0 ? (
          <Named refs={info.blockedBy} />
        ) : (
          <span className="ib-rk-ready">
            <IconCheckCircle size={15} aria-hidden /> Nothing — it’s ready for you.
          </span>
        )}
      </dd>
    </dl>
  );
}

export const OpenReasons = createContext<Set<string> | null>(null);

export function PriorityRow({ row, info, phone, picking, picked, ...props }: PriorityRowProps) {
  // The list's, so a row scrolled away and back is still open.
  const opened = useContext(OpenReasons);
  const [open, setOpen] = useState(() => opened?.has(row.thread_id) === true);
  const toggle = () => {
    opened?.[open ? 'delete' : 'add'](row.thread_id);
    setOpen(!open);
  };
  const [kbd, focus] = useKeyboardFocus(rowHasCard(row) && !phone);
  const wordsId = useId();
  const detailsId = useId();
  const dragA11y = useRowDragA11y(kbd || rowHasBadge(row) ? wordsId : undefined);
  const button = (
    <button
      type="button"
      className={`ib-nrow ib-rk${row.unread ? ' ib-u' : ''}${props.selected && !phone ? ' ib-sel' : ''}${picked ? ' ib-picked' : ''}`}
      aria-pressed={picking ? picked : undefined}
      aria-current={props.selected ? 'true' : undefined}
      onPointerDown={notePressPointer}
      onClick={(event) => pressRow(event, row.thread_id, () => props.onOpen(row))}
      data-thread-id={row.thread_id}
      aria-keyshortcuts={props.keys}
      data-section={row.section}
      data-away={props.away ? '' : undefined}
      data-lit={props.lit ? '' : undefined}
      data-tone={info.tone}
      {...tintProps(props.tint)}
      {...dragA11y}
      {...(phone ? {} : focus)}
    >
      {phone && picking && <PickMark on={picked} />}
      <span className="ib-rk-n" data-priority-place={info.place}>
        {info.place}
      </span>
      <div className="ib-l1">
        <RowTitle row={row} className="ib-title" pill={false} tip={!phone} />
        <span className="ib-t">
          <RowTime row={row} relative={props.relative} />
        </span>
      </div>
      <div className="ib-l2 ib-l2-lead">
        <LeadLine row={row} project={props.project} filtered={props.filtered} tip={!phone} picture />
        {props.place && (
          <span className="ib-place-name" dir="auto">
            {props.place}
          </span>
        )}
        <span className="ib-l2-gap" />
        <StepsCount row={row} />
        <span className="ib-marks">
          <OpenCounts row={row} tip={!phone} card={phone ? undefined : cardOf(row)} open={kbd} />
        </span>
      </div>
      {!info.quiet && <Reason info={info} />}
    </button>
  );
  const after: ReactNode = (
    <>
      {!picking && (
        <button type="button" className="ib-rk-open" aria-expanded={open} aria-controls={open ? detailsId : undefined} aria-label={`Why it is here: ${titleOf(row)}`} onClick={toggle} data-priority-open="">
          <IconChevronSm size={16} aria-hidden />
        </button>
      )}
      <BadgeWords row={row} id={wordsId} open={kbd} />
      {open && !picking && <Details id={detailsId} info={info} />}
    </>
  );
  if (phone) {
    return (
      <div className="ib-rw ib-rk-rw" data-row={row.thread_id} data-menu={props.menu ? '' : undefined}>
        {button}
        {after}
      </div>
    );
  }
  return (
    <RowWithAction row={row} drawn={props.drawn} menu={props.menu} picking={picking} tint={props.tint} onMarkRead={picking ? undefined : props.onMarkRead} onMarkUnread={picking ? undefined : props.onMarkUnread} onSendNow={picking ? undefined : props.onSendNow} after={after}>
      {picking && props.onPick && <PickBox row state={picked ? 'all' : 'none'} label={`Select ${rowLabel(row, titleOf(row))}`} onPick={(event) => props.onPick!(row, event)} />}
      {button}
    </RowWithAction>
  );
}
