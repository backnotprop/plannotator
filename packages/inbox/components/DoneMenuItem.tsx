/**
 * The thread's ⋯: Mark done, or Not done on a thread in Done (doneMenu.ts), in Archive's group right above it, on
 * desktop and in the phone sheet alike. The write is the row menu's (doneWrites.ts).
 */
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { DONE_LABELS, doneMenuAction } from '../doneMenu';
import { doneHost } from '../doneWrites';

export function DoneMenuItem({ threadId }: { threadId: string }) {
  const host = doneHost.current;
  const row = host?.rowOf(threadId);
  const action = doneMenuAction(row);
  if (!host || !row || !action) return null;
  return (
    <Menu.Item className="ib-pmi" label={DONE_LABELS[action]} onClick={() => void host.markDone(row, action === 'done')} data-thread-done-item={action}>
      <Icon name={action === 'done' ? 'check' : 'inbox'} size={15} />
      {DONE_LABELS[action]}
    </Menu.Item>
  );
}
