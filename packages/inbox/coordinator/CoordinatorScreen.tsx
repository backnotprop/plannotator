/** A coordinator augments the ordinary thread pane without remounting it. Its worker tabs
 * have their own focus and reading positions. The window route stays on the coordinator. */
import { cloneElement, createContext, type ReactNode, useCallback, useState, type ReactElement } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { PaneScopeContext, usePaneScope } from '../panes/scope';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ThreadPaneProps } from '../thread/paneProps';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorTags } from './coordinatorTags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorPassedUpPart, CoordinatorSidePart } from './coordinatorLazy';
import { bringIn } from '../thread/QuestionsOnly';
import { passedUpOf, usePassedUpStates, type PassedUpItem } from './passedUpItems';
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

type PaneProps = Pick<ThreadPaneProps, 'notice' | 'sketchHeader' | 'sketchHeaderKey' | 'speakerNames' | 'tagSeam' | 'onToast' | 'coordinatorChat' | 'questionsExtra' | 'onPaneFocus' | 'covered' | 'parked' | 'landing' | 'onLanded' | 'artifacts' | 'onArtifacts'>;

export type WorkerTarget = { id: string; messageId?: string; questionKey?: string };

const NO_ITEMS: readonly PassedUpItem[] = [];

/** A passed-up item's card in the chat: the one on screen ("Only the questions" keeps the chat's mounted, hidden). */
function bringPassedUp(chatId: string, id: string) {
  const cards = [...document.querySelectorAll<HTMLElement>(`section.ib-pane[data-thread-id="${CSS.escape(chatId)}"] [data-co-passed-up="${CSS.escape(id)}"]`)];
  const card = cards.find((c) => c.getClientRects().length > 0) ?? cards[0];
  if (card) bringIn(card);
}

function Screen({ pane, thread, phone, open, host }: ScreenProps & { pane: ReactElement<PaneProps> }) {
  const coordinator = coordinatorOfChat(useCoordinators(), thread.thread_id);
  const scope = usePaneScope();
  const [owner, setOwner] = useState(coordinator?.id);
  const [compact, setCompact] = useState(phone);
  const [showSide, setShowSide] = useState(false);
  // `card`: a passed-up item's, brought into view once its message is.
  const [askMessage, setAskMessage] = useState<{ message: string; card?: string } | null>(null);
  const [target, setTarget] = useState<WorkerTarget | null>(null);
  const [workerFocus, setWorkerFocus] = useState(false);
  const [speakers, setSpeakers] = useState<ReadonlyMap<string, string> | null>(null);
  const [onTop, setOnTop] = useState<ReadonlySet<string> | null>(null);
  const tagSeam = useCoordinatorTags(coordinator !== null);
  const passed = usePassedUpStates(coordinator ? passedUpOf(coordinator) : NO_ITEMS);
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
  const jumpToAsk = (messageId: string | null, card?: string) => {
    if (pane.props.artifacts) pane.props.onArtifacts?.(false);
    setWorkerFocus(false);
    setShowSide(false);
    if (messageId && thread.messages.some((m) => m.id === messageId)) setAskMessage({ message: messageId, card });
    else if (card) requestAnimationFrame(() => bringPassedUp(thread.thread_id, card));
  };
  const inPart = (part: 'open' | 'done') => passed.filter((p) => (part === 'open' ? p.state === 'waiting' : p.state === 'answered' || p.state === 'replaced' || p.state === 'closed')).map((p) => p.item);
  const questionsExtra = {
    open: inPart('open').length,
    done: inPart('done').length,
    draw: (part: 'open' | 'done') => (
      <CoordinatorBoundary retry={CoordinatorPassedUpPart.retry}>
        <CoordinatorPassedUpPart.Part coordinator={coordinator} items={inPart(part)} open={(id) => show({ id })} />
      </CoordinatorBoundary>
    ),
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
  return (
    <StatusOnTop.Provider value={onTop}>
      <CoordinatorRecap owner={coordinator.id}>
        <PaneScopeContext.Provider value={workerFocus || covered ? { ...scope, active: false } : scope}>
          {cloneElement(pane, {
            notice, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}|coordinator|${narrow}`, speakerNames: speakers, tagSeam,
            coordinatorChat: true, onPaneFocus: () => { setWorkerFocus(false); setShowSide(false); },
            questionsExtra,
            landing: landingAsk ? { messageId: landingAsk.message, questionKey: null, terms: [] } : pane.props.landing,
            onLanded: landingAsk ? () => {
              setAskMessage(null);
              if (landingAsk.card) bringPassedUp(thread.thread_id, landingAsk.card);
            } : pane.props.onLanded,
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
