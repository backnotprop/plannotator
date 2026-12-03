/**
 * The coordinator screen (docs/agent-guides/inbox-coordinator.md): a coordinator's chat is the ordinary thread view
 * (`ThreadPane`, unchanged), with the summary above its messages, its threads under the messages they came from, and
 * its list beside it; or, while open, its own page in the chat's place. Any other thread, or the switch off: the pane
 * as it is. Wired in thread/ThreadSlot.tsx by `withCoordinator` around the pane.
 *
 * Beside the coordinator's list the Inbox list steps aside (drawn and hidden, as full screen keeps it; the sidebar
 * stays), as the drawn screen has it. The chat opens on its summary. A phone has no room beside the chat: the list is
 * behind a "Threads" toggle above the messages instead.
 */
import { cloneElement, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorList } from './CoordinatorList';
import { CoordinatorSince, CoordinatorUnder } from './CoordinatorChat';
import { CoordinatorPage, openCoordinatorPage, useCoordinatorPageOpen } from './CoordinatorPage';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorLines } from './useCoordinatorLines';

interface ScreenProps {
  thread: InboxThread;
  phone: boolean;
  /** Opens a thread in the Inbox. */
  open: (thread: string) => void;
}

/** Once per chat opened: the pane shows its top, where "Since you were last here" is, after the thread's own landing. */
function useSummaryFirst(threadId: string, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => {
      const body = document.querySelector(`section.ib-pane[data-thread-id="${CSS.escape(threadId)}"] [data-coordinator-since]`);
      body?.scrollIntoView({ block: 'start' });
    }, 400);
    return () => clearTimeout(timer);
  }, [threadId, on]);
}

function Screen({ pane, thread, phone, open }: ScreenProps & { pane: ReactElement<{ notice?: ReactNode }> }) {
  const coordinators = useCoordinators();
  const coordinator = coordinatorOfChat(coordinators, thread.thread_id);
  const lines = useCoordinatorLines(coordinator);
  const pageOpen = useCoordinatorPageOpen(thread.thread_id);
  const [listOpen, setListOpen] = useState(false);
  const messageIds = useMemo(() => new Set(thread.messages.map((m) => m.id)), [thread.messages]);
  useSummaryFirst(thread.thread_id, !!coordinator?.summary);
  // The list's steps and looks come with Grid's fields: asked for while this screen shows.
  const shows = !!coordinator;
  useEffect(() => {
    if (!shows) return;
    gridAskedByCoordinator(true);
    return () => gridAskedByCoordinator(false);
  }, [shows]);
  // Another thread opened: the page closes.
  useEffect(() => () => openCoordinatorPage(null), [thread.thread_id]);
  // One shape whatever the record says, so the thread's pane is never drawn anew when a chat becomes a coordinator's,
  // or its page opens (the page covers the pane, inbox coordinator.css).
  if (!coordinator) return <>{cloneElement(pane, { notice: pane.props.notice })}{null}{null}</>;
  const root = thread.messages[0];
  const agent = root?.launch?.agent ?? null;
  const name = coordinator.name ?? thread.thread_name ?? thread.subject ?? '';
  const list = <CoordinatorList coordinator={coordinator} lines={lines} onOpen={open} />;
  const notice = (
    <>
      {pane.props.notice}
      <CoordinatorSince coordinator={coordinator} lines={lines} onOpen={open} />
      {phone && lines.lines.length > 0 && (
        <div className="ib-co-phone">
          <button type="button" className="ib-co-btn" aria-expanded={listOpen} onClick={() => setListOpen((o) => !o)} data-co-phone-toggle="">
            <Icon name={listOpen ? 'chevU' : 'chevD'} size={14} />
            {`Threads ${lines.lines.length}`}
          </button>
          {listOpen && list}
        </div>
      )}
      <CoordinatorUnder coordinator={coordinator} lines={lines} messageIds={messageIds} onOpen={open} />
    </>
  );
  return (
    <>
      {cloneElement(pane, { notice })}
      {pageOpen ? <CoordinatorPage coordinator={coordinator} name={name} agent={agent} lines={lines} onOpen={open} /> : null}
      {!phone && !pageOpen ? list : null}
    </>
  );
}

/** The pane, as a coordinator's screen when its thread is a coordinator's chat (and the switch is on). */
export function withCoordinator(props: ScreenProps, pane: ReactElement<{ notice?: ReactNode }>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
