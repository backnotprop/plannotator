import { IconBan, IconDraft, IconInProgress, IconInReview, IconLinearDone, IconTodo } from '@pierre/icons';
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn } from '@plannotator/core/inbox-types';

const MARKS = {
  backlog: IconDraft,
  todo: IconTodo,
  in_progress: IconInProgress,
  in_review: IconInReview,
  done: IconLinearDone,
  dropped: IconBan,
} as const;

export function StatusMark({ column, size = 14, named = false }: { column: InboxCardColumn; size?: number; named?: boolean }) {
  const Mark = MARKS[column as keyof typeof MARKS] ?? IconTodo;
  return (
    <span className="ib-smark" data-col={column} role={named ? 'img' : undefined} aria-label={named ? INBOX_CARD_COLUMN_LABELS[column] : undefined} aria-hidden={named ? undefined : true}>
      <Mark size={size} />
    </span>
  );
}
