/**
 * The thread's "…" menu, only while the `coordinator` switch is on (docs/agent-guides/inbox-coordinator.md): "Make
 * this a coordinator" on a thread that can be one (this computer's, started by the person with an agent the Inbox
 * launched, not held by a coordinator: packages/shared/inbox/coordinator.ts `chatRefusal`, `makeRefusal`), and
 * "Instructions and setup" (its page) and "Stop coordinator" (stopCoordinator.ts) on a live coordinator's chat.
 */
import { Menu } from '@base-ui/react/menu';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { chatRefusal, makeRefusal } from '../../shared/inbox/coordinator';
import { Icon } from '../icons';
import { openCoordinatorPage } from './coordinatorPageOpen';
import { coordinatorOfChat, coordinatorWrites, useCoordinators } from './coordinatorStore';
import { STOP_COORDINATOR, stopCoordinator } from './stopCoordinator';

export function CoordinatorMenuItem({ thread }: { thread: Pick<InboxThread, 'thread_id' | 'messages'> }) {
  const coordinators = useCoordinators();
  if (!coordinators.on) return null;
  const mine = coordinatorOfChat(coordinators, thread.thread_id);
  const root = thread.messages[0];
  const can = !mine && root && !chatRefusal(root) && !makeRefusal(coordinators.live, thread.thread_id);
  if (!mine && !can) return null;
  const label = mine ? 'Instructions and setup' : 'Make this a coordinator';
  const press = () => (mine ? openCoordinatorPage(thread.thread_id) : void coordinatorWrites.make(thread.thread_id).catch(() => {}));
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi" label={label} onClick={press} data-coordinator-item={mine ? 'page' : 'make'}>
        <Icon name="layers" size={15} />
        {label}
      </Menu.Item>
      {mine && (
        <Menu.Item className="ib-pmi" label={STOP_COORDINATOR} onClick={() => void stopCoordinator(mine)} data-coordinator-item="stop">
          <Icon name="stop" size={15} />
          {STOP_COORDINATOR}
        </Menu.Item>
      )}
    </>
  );
}
