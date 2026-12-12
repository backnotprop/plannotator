import { IconBan, IconDraft, IconInProgress, IconInReview, IconLinearDone, IconTodo } from '@pierre/icons';
import type { InboxBoardColumnColour, InboxCardColumn } from '@plannotator/core/inbox-types';

const MARKS = {
  backlog: IconDraft,
  todo: IconTodo,
  in_progress: IconInProgress,
  in_review: IconInReview,
  done: IconLinearDone,
  dropped: IconBan,
} as const;

/** `tone`: a Board column's colour (the person's), else the state's own. */
export function StatusMark({ column, size = 14, tone }: { column: InboxCardColumn; size?: number; tone?: InboxBoardColumnColour }) {
  const Mark = MARKS[column as keyof typeof MARKS] ?? IconTodo;
  return (
    <span className="ib-smark" data-col={column} data-tone={tone} aria-hidden="true">
      <Mark size={size} />
    </span>
  );
}
