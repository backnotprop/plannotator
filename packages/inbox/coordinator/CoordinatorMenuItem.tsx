/**
 * The thread's "…" menu, only while the `coordinator` switch is on (docs/agent-guides/inbox-coordinator.md): "Make
 * this a coordinator" on a thread that can be one (this computer's, with an agent in it: one the Inbox launched, a
 * session the person wrote to or an agent's own thread; not a routine's run or a Swarm copy; not held by a coordinator:
 * packages/shared/inbox/coordinator.ts `chatRefusal`, `makeRefusal`), and
 * "Instructions and setup" (its page), "Switch agent…" (the page with its Agent menu open), "Change icon" (the Tot picker on the header's face, totPick.ts) and "Stop coordinator" (stopCoordinator.ts) on a live coordinator's chat.
 */
import { Menu } from '@base-ui/react/menu';
import { inboxHolderOf, inboxRemovedFrom, type InboxThread, isPersonAuthor } from '@plannotator/core/inbox-types';
import { chatRefusal, makeRefusal } from '../../shared/inbox/coordinator';
import { Icon } from '../icons';
import { machineOf } from '../inboxUrl';
import { openAgentMenu, SWITCH_AGENT } from './coordinatorAgentAsk';
import { openCoordinatorPage } from './coordinatorPageOpen';
import { coordinatorOfChat, coordinatorWrites, useCoordinators } from './coordinatorStore';
import { STOP_COORDINATOR, stopCoordinator } from './stopCoordinator';
import { CHANGE_TOT, openTotPicker, pressedByFinger } from './totPick';

/**
 * The session that owns the thread now, as the server's `store.threadOwner` reads it (hand-offs aside): its newest
 * agent the person did not remove, else the session it was addressed to, else the latest one a reply went to.
 */
export function threadOwnerSession(messages: InboxThread['messages']): string | null {
  const kept = (session: string | null | undefined): session is string => !!session && !inboxRemovedFrom(messages, session);
  const reversed = [...messages].reverse();
  const writer = reversed.find((m) => m.author.kind === 'agent' && kept(inboxHolderOf(m)));
  if (writer) return inboxHolderOf(writer);
  if (kept(messages[0]?.to?.session)) return messages[0]!.to!.session;
  return reversed.find((m) => isPersonAuthor(m.author) && kept(m.to?.session))?.to?.session ?? null;
}

export function CoordinatorMenuItem({ thread }: { thread: Pick<InboxThread, 'thread_id' | 'messages'> }) {
  const coordinators = useCoordinators();
  if (!coordinators.on) return null;
  const mine = coordinatorOfChat(coordinators, thread.thread_id);
  const root = thread.messages[0];
  // An agent in it: one the Inbox launched, or its owner (the server's check). A linked computer's thread is refused there.
  const owner = threadOwnerSession(thread.messages);
  const agent = !!root?.launch || !!owner;
  const held = makeRefusal(coordinators.live, thread.thread_id, { session: owner, of: (c) => c.chat_agent?.session });
  const can = !mine && root && !machineOf(thread.thread_id) && !chatRefusal(root, agent) && !held;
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
        <Menu.Item className="ib-pmi" label={SWITCH_AGENT} onClick={() => openAgentMenu(thread.thread_id)} data-coordinator-item="switch">
          <Icon name="swap" size={15} />
          {SWITCH_AGENT}
        </Menu.Item>
      )}
      {mine && (
        // The picker opens on the header's face; focus comes back to this menu's "…".
        <Menu.Item className="ib-pmi" label={CHANGE_TOT} onClick={(event) => openTotPicker(thread.thread_id, 'head', document.querySelector<HTMLElement>(`section.ib-pane[data-thread-id="${CSS.escape(thread.thread_id)}"] [data-thread-more]`), pressedByFinger(event))} data-coordinator-item="tot">
          <Icon name="user" size={15} />
          {CHANGE_TOT}
        </Menu.Item>
      )}
      {mine && (
        <Menu.Item className="ib-pmi" label={STOP_COORDINATOR} onClick={() => void stopCoordinator(mine)} data-coordinator-item="stop">
          <Icon name="stop" size={15} />
          {STOP_COORDINATOR}
        </Menu.Item>
      )}
    </>
  );
}
