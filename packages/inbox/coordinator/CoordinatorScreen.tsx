/**
 * The coordinator screen (docs/agent-guides/inbox-coordinator.md): a coordinator's chat is the ordinary thread view
 * (`ThreadPane`, unchanged), with the summary above its messages, its threads under the messages they came from, and
 * its list beside it; or, while open, its own page in the chat's place. Wired in thread/ThreadSlot.tsx by
 * `withCoordinator` around the pane.
 *
 * Small and loaded with the window: the switch off, or any thread that is not a coordinator's chat, gets the pane as it
 * is, with no hook of the coordinator's (no lines, no clock, no subscription but the record's, which reads nothing while
 * off). A coordinator's chat draws its pieces from the coordinator's chunk (coordinatorLazy.tsx). The pane keeps its
 * place in both shapes, so it is never drawn anew when a chat becomes a coordinator's.
 *
 * Beside the coordinator's list the Inbox list steps aside (drawn and hidden, as full screen keeps it; the sidebar
 * stays). A phone has no room beside the chat: the list is behind a "Threads" toggle above the messages instead.
 */
import { cloneElement, type ReactElement, type ReactNode } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { CoordinatorBoundary, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';

interface ScreenProps {
  thread: InboxThread;
  phone: boolean;
  /** Opens a thread in the Inbox. */
  open: (thread: string) => void;
}

function Screen({ pane, thread, phone, open }: ScreenProps & { pane: ReactElement<{ notice?: ReactNode }> }) {
  const coordinator = coordinatorOfChat(useCoordinators(), thread.thread_id);
  if (!coordinator) return <>{pane}{null}</>;
  const props = { coordinator, thread, phone, open };
  const notice = (
    <>
      {pane.props.notice}
      <CoordinatorBoundary retry={CoordinatorNoticePart.retry}>
        <CoordinatorNoticePart.Part {...props} />
      </CoordinatorBoundary>
    </>
  );
  return (
    <>
      {cloneElement(pane, { notice })}
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part {...props} />
      </CoordinatorBoundary>
    </>
  );
}

/** The pane, as a coordinator's screen when its thread is a coordinator's chat (and the switch is on). */
export function withCoordinator(props: ScreenProps, pane: ReactElement<{ notice?: ReactNode }>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
