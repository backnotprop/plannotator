/** A coordinator augments the ordinary thread pane without remounting it. Its worker tabs
 * have their own focus and reading positions. The window route stays on the coordinator. */
import { cloneElement, createContext, type ReactNode, useCallback, useState, type ReactElement } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { PaneScopeContext, usePaneScope } from '../panes/scope';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ThreadPaneProps } from '../thread/paneProps';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorTags } from './coordinatorTags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';
import { StatusOnTop } from './statusOnTop';

/** The heading opens the recap drawn with the notice's existing worker data. */
export const RecapContext = createContext<{ open: boolean; setOpen: (open: boolean) => void } | null>(null);

export function CoordinatorRecap({ children, owner }: { children: ReactNode; owner?: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const value = owner ? { open: shown === owner, setOpen: (open: boolean) => setShown(open ? owner : null) } : null;
  return <RecapContext.Provider value={value}>{children}</RecapContext.Provider>;
}

interface ScreenProps {
  thread: InboxThread;
  phone: boolean;
  host?: ThreadSlotHost;
  open: (thread: string) => void;
}

type PaneProps = Pick<ThreadPaneProps, 'notice' | 'footNote' | 'sketchHeader' | 'sketchHeaderKey' | 'speakerNames' | 'tagSeam' | 'onToast' | 'coordinatorChat' | 'onPaneFocus' | 'covered' | 'parked' | 'landing' | 'onLanded' | 'artifacts' | 'onArtifacts'>;

export type WorkerTarget = { id: string; messageId?: string; questionKey?: string };

function Screen({ pane, thread, phone, open, host }: ScreenProps & { pane: ReactElement<PaneProps> }) {
  const coordinator = coordinatorOfChat(useCoordinators(), thread.thread_id);
  const scope = usePaneScope();
  const [owner, setOwner] = useState(coordinator?.id);
  const [compact, setCompact] = useState(phone);
  const [showSide, setShowSide] = useState(false);
  const [askMessage, setAskMessage] = useState<string | null>(null);
  const [target, setTarget] = useState<WorkerTarget | null>(null);
  const [workerFocus, setWorkerFocus] = useState(false);
  const [speakers, setSpeakers] = useState<ReadonlyMap<string, string> | null>(null);
  const [onTop, setOnTop] = useState<ReadonlySet<string> | null>(null);
  const tagSeam = useCoordinatorTags(coordinator !== null);
  const show = useCallback((next: WorkerTarget | null) => {
    setTarget(next);
    setShowSide(true);
    setWorkerFocus(next !== null);
  }, []);
  if (owner !== coordinator?.id) {
    setOwner(coordinator?.id);
    setShowSide(false);
    setTarget(null);
    setAskMessage(null);
    setSpeakers(null);
    setOnTop(null);
    setWorkerFocus(false);
  }
  if (!coordinator) return <StatusOnTop.Provider value={null}><CoordinatorRecap><PaneScopeContext.Provider value={scope}>{pane}</PaneScopeContext.Provider></CoordinatorRecap>{null}</StatusOnTop.Provider>;
  const narrow = phone || compact;
  const covered = narrow && showSide;
  // Reveal the chat first on narrow screens. The ordinary message landing unfolds earlier messages,
  // focuses the request, and records a return position without changing the route or worker tabs.
  const landingAsk = !pane.props.artifacts && !pane.props.covered && !pane.props.parked ? askMessage : null;
  const jumpToAsk = (messageId: string) => {
    if (pane.props.artifacts) pane.props.onArtifacts?.(false);
    setWorkerFocus(false);
    setShowSide(false);
    setAskMessage(messageId);
  };
  const back = () => {
    setShowSide(false);
    setWorkerFocus(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-thread-id="${CSS.escape(thread.thread_id)}"] [data-co-phone-toggle]`)?.focus());
  };
  const props = { coordinator, thread, phone, open: (id: string) => show({ id }) };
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
        <CoordinatorHeadPart.Part {...props} compact={narrow} showList={() => show(null)} sidebar={!!host && !phone} onToast={pane.props.onToast} />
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
      <CoordinatorRecap owner={coordinator.id}>
        <PaneScopeContext.Provider value={workerFocus || covered ? { ...scope, active: false } : scope}>
          {cloneElement(pane, {
            notice, footNote, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}|coordinator|${narrow}`, speakerNames: speakers, tagSeam,
            coordinatorChat: true, onPaneFocus: () => { setWorkerFocus(false); setShowSide(false); },
            landing: landingAsk ? { messageId: landingAsk, questionKey: null, terms: [] } : pane.props.landing,
            onLanded: landingAsk ? () => setAskMessage(null) : pane.props.onLanded,
            covered: covered || pane.props.covered, parked: covered || pane.props.parked,
          })}
        </PaneScopeContext.Provider>
      </CoordinatorRecap>
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part key={coordinator.id} {...props} host={host} target={target} show={show} compact={narrow} visible={!narrow || showSide} obscured={pane.props.parked || pane.props.covered}
          onJumpToAsk={jumpToAsk} onCompact={setCompact} onBack={back} workerFocus={workerFocus && scope.active} onWorkerFocus={setWorkerFocus} openOutside={open} />
      </CoordinatorBoundary>
    </StatusOnTop.Provider>
  );
}

export function withCoordinator(props: ScreenProps, pane: ReactElement<PaneProps>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
