/**
 * What sits at the top of a thread's foot (ThreadPane's `footNote`): the background-work strip (parts/TaskStrip.tsx),
 * then the "Reconnecting…" line when the slot passes one.
 */
import type { ReactNode } from 'react';
import { TaskStrip } from '../parts/TaskStrip';
import { readThreadTasks } from '../data/threadTasks';

export function ThreadFoot({ threadId, reconnect }: { threadId: string; reconnect: ReactNode }) {
  return (
    <>
      <TaskStrip threadId={threadId} load={readThreadTasks} />
      {/* No list beside it (ThreadSlot passes `reconnect` only then): the list's "Reconnecting…" line (and its Reload) is at the thread's foot instead. */}
      {reconnect}
    </>
  );
}
