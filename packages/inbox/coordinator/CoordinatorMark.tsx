/**
 * A held thread's state as an icon (docs/agent-guides/inbox-coordinator.md): needs you is the Inbox's own animated
 * question bubble (agents/rexMark.tsx, the mark that sits on agent icons), or its action box (RowBadge.tsx `ActionBadge`)
 * when only action items wait; stuck a red circled cross; working a live
 * ring (still under reduced motion); open but quiet a still ring; in review and merged the pull request marks the
 * Board draws (board/RefMark.tsx); shipped a green tick; done a quiet tick. Words for each, for a screen reader and
 * beside the icon where a line has room.
 */
import { memo } from 'react';
import { watchRing } from '../agents/motion';
import type { CoordinatorGroup, CoordinatorMark as Mark } from '../../shared/inbox/coordinator-groups';
import { RexMark } from '../agents/rexMark';
import { RefMarkIcon } from '../board/RefMark';
import { Icon } from '../icons';

export const GROUP_WORDS: Record<CoordinatorGroup | 'quiet', string> = {
  quiet: 'Quiet',
  needs_you: 'Needs you',
  stuck: 'Stuck',
  working: 'Working',
  in_review: 'In review',
  merged: 'Merged',
  done: 'Done',
};

const MARK_WORDS: Record<Mark, string> = {
  question: 'Needs you',
  action: 'Needs you',
  archived: 'Archived',
  stuck: 'Stuck',
  working: 'Working',
  idle: 'Working',
  review: 'In review',
  merged: 'Merged',
  shipped: 'Shipped',
  done: 'Done',
};

export const markWords = (mark: Mark) => MARK_WORDS[mark];

export const CoordinatorMark = memo(function CoordinatorMark({ mark, seed }: { mark: Mark; seed: string }) {
  return (
    <span className="ib-co-mark" data-co-mark={mark}>
      {mark === 'question' ? (
        <span className="ib-mk ib-co-ask">
          <RexMark mark={{ state: 'blocked', kind: 'question' }} seed={seed} size={30} quiet />
        </span>
      ) : mark === 'action' ? (
        <Icon name="todoOpen" size={14} />
      ) : mark === 'stuck' ? (
        <Icon name="xCircle" size={14} />
      ) : mark === 'working' || mark === 'idle' ? (
        <span className="ib-co-ring" ref={mark === 'working' ? watchRing : undefined} />
      ) : mark === 'review' ? (
        <RefMarkIcon kind="pr" state="open" size={14} />
      ) : mark === 'merged' ? (
        <RefMarkIcon kind="pr" state="merged" size={14} />
      ) : (
        <Icon name={mark === 'archived' ? 'archive' : 'checkCircle'} size={14} />
      )}
      <span className="ib-sr">{MARK_WORDS[mark]}</span>
    </span>
  );
});
