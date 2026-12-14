/** A coordinator augments the ordinary thread pane without remounting it. Its worker tabs
 * have their own focus and reading positions. The window route stays on the coordinator. */
import { cloneElement, createContext, type ReactNode, useCallback, useRef, useState, type ReactElement } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { PaneScopeContext, usePaneScope } from '../panes/scope';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ThreadPaneProps } from '../thread/paneProps';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorTags } from './coordinatorTags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorPassedUpPart, CoordinatorRunFacePart, CoordinatorSidePart } from './coordinatorLazy';
import { passedUpOf, usePassedUpStates, type PassedUpItem } from './passedUpItems';
import { StatusOnTop } from './statusOnTop';
import { fileNameIn, type CoordinatorFile, type CoordinatorFileTab } from './coordinatorFiles';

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

type PaneProps = Pick<ThreadPaneProps, 'notice' | 'sketchHeader' | 'sketchHeaderKey' | 'speakerNames' | 'tagSeam' | 'onToast' | 'coordinatorChat' | 'runLead' | 'questionsExtra' | 'onPaneFocus' | 'covered' | 'parked' | 'landing' | 'onLanded' | 'artifacts' | 'onArtifacts' | 'file' | 'onOpenFile'>;

export type WorkerTarget = { id: string; messageId?: string; questionKey?: string; file?: CoordinatorFile; fileName?: string };

/** The chat's file tab: none; open (the route's `file`, in front); behind (closed by another tab coming to the front, its tab kept). */
type ChatFileState = { state: 'none' } | ({ state: 'open' | 'behind' } & CoordinatorFileTab);

export interface ChatFileTabs {
  tab: CoordinatorFileTab | null;
  open: boolean;
  show: () => void;
  remove: () => void;
}

const NO_ITEMS: readonly PassedUpItem[] = [];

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
  const [wideTabs, setWideTabs] = useState(false);
  const tagSeam = useCoordinatorTags(coordinator !== null);
  const passed = usePassedUpStates(coordinator ? passedUpOf(coordinator) : NO_ITEMS);
  const fileNow = pane.props.file ?? null;
  const fileKey = fileNow ? JSON.stringify(fileNow) : '';
  const [seenFile, setSeenFile] = useState('');
  const [chatFileTab, setChatFileTab] = useState<ChatFileState>({ state: 'none' });
  const latest = useRef({ file: fileNow, onOpenFile: pane.props.onOpenFile });
  latest.current = { file: fileNow, onOpenFile: pane.props.onOpenFile };
  const closeChatFile = useCallback((next: 'behind' | 'none') => {
    if (!latest.current.file) return;
    setChatFileTab((tab) => (next === 'behind' && tab.state === 'open' ? { ...tab, state: 'behind' } : { state: 'none' }));
    latest.current.onOpenFile?.(null);
  }, []);
  if (fileKey !== seenFile) {
    setSeenFile(fileKey);
    if (fileNow) {
      setChatFileTab({ state: 'open', file: fileNow, name: fileNameIn(thread, fileNow.id) });
      setShowSide(true);
      setTarget(null);
      setWorkerFocus(false);
    } else if (chatFileTab.state === 'open') setChatFileTab({ state: 'none' });
  }
  const show = useCallback((next: WorkerTarget | null) => {
    closeChatFile('behind');
    setTarget(next);
    setShowSide(true);
    setWorkerFocus(next !== null);
  }, [closeChatFile]);
  if (owner !== coordinator?.id) {
    setOwner(coordinator?.id);
    setShowSide(false);
    setTarget(null);
    setAskMessage(null);
    setSpeakers(null);
    setOnTop(null);
    setWorkerFocus(false);
    setChatFileTab({ state: 'none' });
    setSeenFile('');
    setWideTabs(false);
  }
  if (!coordinator) return <StatusOnTop.Provider value={null}><CoordinatorRecap><PaneScopeContext.Provider value={scope}>{pane}</PaneScopeContext.Provider></CoordinatorRecap>{null}</StatusOnTop.Provider>;
  const narrow = phone || compact;
  const wide = !narrow && wideTabs;
  const covered = (narrow && showSide) || wide;
  // Reveal the chat first on narrow screens. The ordinary message landing unfolds earlier messages,
  // focuses the request, and records a return position without changing the route or worker tabs.
  const landingAsk = !pane.props.artifacts && !pane.props.covered && !pane.props.parked ? askMessage : null;
  const jumpToAsk = (messageId: string) => {
    if (pane.props.artifacts) pane.props.onArtifacts?.(false);
    setWorkerFocus(false);
    setShowSide(false);
    setAskMessage(messageId);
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
    closeChatFile('behind');
    setShowSide(false);
    setWorkerFocus(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-thread-id="${CSS.escape(thread.thread_id)}"] [data-co-phone-toggle]`)?.focus());
  };
  const props = { coordinator, thread, phone, open: (id: string) => show({ id }) };
  const chatFile: ChatFileTabs = {
    tab: chatFileTab.state === 'none' ? null : chatFileTab,
    open: chatFileTab.state === 'open',
    show: () => {
      if (chatFileTab.state === 'behind') pane.props.onOpenFile?.({ ...chatFileTab.file, view: 'side' }, { replace: true });
    },
    remove: () => (fileNow ? closeChatFile('none') : setChatFileTab({ state: 'none' })),
  };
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
        {/* The chat's viewer is in its pane: while its file is in front, the pane keeps its keys though it is covered. */}
        <PaneScopeContext.Provider value={workerFocus || (covered && !fileNow) ? { ...scope, active: false } : scope}>
          {cloneElement(pane, {
            notice, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}|coordinator|${narrow}`, speakerNames: speakers, tagSeam,
            coordinatorChat: true, runLead: coordinator ? <CoordinatorBoundary retry={CoordinatorRunFacePart.retry}><CoordinatorRunFacePart.Part coordinator={coordinator} thread={thread} /></CoordinatorBoundary> : undefined, onPaneFocus: () => { setWorkerFocus(false); setShowSide(false); },
            questionsExtra,
            landing: landingAsk ? { messageId: landingAsk, questionKey: null, terms: [] } : pane.props.landing,
            onLanded: landingAsk ? () => setAskMessage(null) : pane.props.onLanded,
            covered: covered || pane.props.covered, parked: covered || pane.props.parked,
          })}
        </PaneScopeContext.Provider>
      </CoordinatorRecap>
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part key={coordinator.id} {...props} host={host} target={target} show={show} compact={narrow} visible={!narrow || showSide} obscured={pane.props.parked || pane.props.covered}
          chatFile={chatFile} wide={wide} onWide={() => setWideTabs(!wide)} onJumpToAsk={jumpToAsk} onCompact={setCompact} onBack={back} workerFocus={workerFocus && scope.active} onWorkerFocus={setWorkerFocus} openOutside={open} />
      </CoordinatorBoundary>
    </StatusOnTop.Provider>
  );
}

export function withCoordinator(props: ScreenProps, pane: ReactElement<PaneProps>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
