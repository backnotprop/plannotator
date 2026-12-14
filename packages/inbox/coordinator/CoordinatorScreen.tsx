/**
 * The coordinator screen (docs/agent-guides/inbox-coordinator.md): a coordinator's chat is the ordinary thread view
 * (`ThreadPane`, unchanged), with its presence and summary above its messages (and, scrolled past, its face, name and
 * state in the header's title place: the pane's `sketchHeader`), its own messages under its name (`speakerNames`), its
 * threads under the messages they came from, and its list beside it; or, while open, its own page in the chat's place.
 * Wired in thread/ThreadSlot.tsx by `withCoordinator` around the pane.
 *
 * Small and loaded with the window: the switch off, or any thread that is not a coordinator's chat, gets the pane as it
 * is, with no hook of the coordinator's (no lines, no clock, no subscription but the record's, which reads nothing while
 * off). A coordinator's chat draws its pieces from the coordinator's chunk (coordinatorLazy.tsx). The pane keeps its
 * place in both shapes, so it is never drawn anew when a chat becomes a coordinator's.
 *
 * Beside the coordinator's list the Inbox list steps aside (drawn and hidden, as full screen keeps it; the sidebar
 * stays). A phone has no room beside the chat: the list is behind a "Threads" toggle above the messages instead.
 */
import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxToastModel } from '../components/Toast';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorUp } from './coordinatorUp';
import { useCoordinatorTags } from './coordinatorTags';
import type { TagOption } from '../tags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';
import { StatusOnTop } from './statusOnTop';

interface ScreenProps {
  thread: InboxThread;
  phone: boolean;
  /** Opens a thread in the Inbox. */
  open: (thread: string) => void;
}

type PaneProps = { notice?: ReactNode; footNote?: ReactNode; sketchHeader?: ReactNode; sketchHeaderKey?: string; speakerNames?: ReadonlyMap<string, string> | null; tagSeam?: ((options: TagOption[]) => TagOption[]) | null; onToast?: (toast: Omit<InboxToastModel, 'id'>) => void };

function Screen({ pane, thread, phone, open }: ScreenProps & { pane: ReactElement<PaneProps> }) {
  const coordinator = coordinatorOfChat(useCoordinators(), thread.thread_id);
  // Its agent's sessions with the coordinator's name, set by its notice (no hook reads anything for a plain pane).
  const [speakers, setSpeakers] = useState<ReadonlyMap<string, string> | null>(null);
  // Its agent's sessions, named or not: their status mark is on its top face (statusOnTop.ts).
  const [onTop, setOnTop] = useState<ReadonlySet<string> | null>(null);
  // Its presence gone up: the header carries its face and name, so a phone's header gives way again. A plain pane: no subscription.
  const up = useCoordinatorUp(thread.thread_id, coordinator !== null);
  // `@` names the agent to use; the message goes to the coordinator only (coordinatorTags.ts). A plain pane: no read.
  const tagSeam = useCoordinatorTags(coordinator !== null);
  // The same shape for every pane (the pane keeps its place); only a coordinator's chat names its agent's sessions.
  if (!coordinator) return <StatusOnTop.Provider value={null}>{pane}{null}</StatusOnTop.Provider>;
  const props = { coordinator, thread, phone, open };
  const notice = (
    <>
      {pane.props.notice}
      <CoordinatorBoundary retry={CoordinatorNoticePart.retry}>
        <CoordinatorNoticePart.Part {...props} onSpeakers={setSpeakers} onStatusOnTop={setOnTop} onToast={pane.props.onToast} />
      </CoordinatorBoundary>
    </>
  );
  const sketchHeader = (
    <>
      <CoordinatorBoundary retry={CoordinatorHeadPart.retry}>
        <CoordinatorHeadPart.Part coordinator={coordinator} thread={thread} />
      </CoordinatorBoundary>
      {pane.props.sketchHeader}
    </>
  );
  // A tag here names the agent for the coordinator to use; it never wakes that session itself.
  const footNote = (
    <>
      <p className="ib-st" data-coordinator-note="">
        Only the coordinator gets this message. @ names tell it which agent to use.
      </p>
      {pane.props.footNote}
    </>
  );
  return (
    <StatusOnTop.Provider value={onTop}>
      {cloneElement(pane, { notice, footNote, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}${up ? '|coordinator' : ''}`, speakerNames: speakers, tagSeam })}
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part {...props} />
      </CoordinatorBoundary>
    </StatusOnTop.Provider>
  );
}

/** The pane, as a coordinator's screen when its thread is a coordinator's chat (and the switch is on). */
export function withCoordinator(props: ScreenProps, pane: ReactElement<PaneProps>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
