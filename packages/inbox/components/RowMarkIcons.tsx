/** The marks at the end of a list row (InboxList.tsx). */
import type { ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { PinMark } from '../parts/RowPin';
import { RowPullsMark } from '../threadPulls/ThreadPulls';
import { cardOf, OpenCounts, shownMarks } from './rowParts';
import { rowStepsLeft, StepsMark } from './RowSteps';
import { RowTip } from './RowTip';

export const guideWord = (row: InboxListRow) => (row.guide_walkthrough ? 'Walkthrough' : 'Guided review');

/** The record's 1.1: a thread that carries a guided review says so after its subject, by its icon (the owner, 2026-12-16: no words); the words are its name and tooltip. */
export function GuideMark({ row }: { row: InboxListRow }) {
  if (!row.guide || row.section === 'sent') return null;
  const word = guideWord(row);
  return (
    <RowTip content={word}>
      <span className="ib-att" data-guide-mark="" role="img" aria-label={word}>
        <Icon name="book" size={13} />
      </span>
    </RowTip>
  );
}

/** A row's marks, always in this order. The logos end a narrow row, under its time; a wide row's stand before the star's place, in one line down the list. */
export function RowMarkIcons({ row, tagName, pinned, onUnstar, noPulls, status, kbd = false, phone = false, logos, starRoom = false }: { row: InboxListRow; tagName?: ReactNode; pinned: boolean; onUnstar?: () => void; noPulls: boolean; status: boolean; kbd?: boolean; phone?: boolean; logos: ReactNode; starRoom?: boolean }) {
  if (!logos && !tagName && !row.guide && !row.pulls && !pinned && !status && !shownMarks(row) && !rowStepsLeft(row)) return null;
  return (
    <span className="ib-marks">
      {tagName}
      <GuideMark row={row} />
      <StepsMark row={row} kbd={kbd} />
      <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />
      <OpenCounts row={row} tip={!phone} status={status} card={phone ? undefined : cardOf(row)} open={kbd} />
      {starRoom && logos}
      {pinned ? <PinMark threadId={row.thread_id} press={!!onUnstar} /> : starRoom && <span className="ib-star-room" />}
      {!starRoom && logos}
    </span>
  );
}
