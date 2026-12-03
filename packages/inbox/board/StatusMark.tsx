import { IconBan, IconDraft, IconInProgress, IconInReview, IconLinearDone, IconTodo } from '@pierre/icons';
import type { InboxCardColumn } from '@plannotator/core/inbox-types';

const MARKS = {
  backlog: IconDraft,
  todo: IconTodo,
  in_progress: IconInProgress,
  in_review: IconInReview,
  done: IconLinearDone,
  dropped: IconBan,
} as const;

export function StatusMark({ column, size = 14 }: { column: InboxCardColumn; size?: number }) {
  const Mark = MARKS[column as keyof typeof MARKS] ?? IconTodo;
  return (
    <span className="ib-smark" data-col={column} aria-hidden="true">
      <Mark size={size} />
    </span>
  );
}
