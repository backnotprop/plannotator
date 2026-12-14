/** A coordinator augments the ordinary thread pane without remounting it. Its worker tabs
 * have their own focus and reading positions. The window route stays on the coordinator.
 * A file the chat opens (the route's `file=`) is shown as a tab beside Threads, drawn by the chat's own viewer. */
import { cloneElement, createContext, type ReactNode, useCallback, useRef, useState, type ReactElement } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { PaneScopeContext, usePaneScope } from '../panes/scope';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ThreadPaneProps } from '../thread/paneProps';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorTags } from './coordinatorTags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';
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

type PaneProps = Pick<ThreadPaneProps, 'notice' | 'sketchHeader' | 'sketchHeaderKey' | 'speakerNames' | 'tagSeam' | 'onToast' | 'coordinatorChat' | 'onPaneFocus' | 'covered' | 'parked' | 'landing' | 'onLanded' | 'artifacts' | 'onArtifacts' | 'file' | 'onOpenFile'>;

/** A worker's tab; with `file`, that worker's file tab (its viewer, named `fileName`). */
export type WorkerTarget = { id: string; messageId?: string; questionKey?: string; file?: CoordinatorFile; fileName?: string };

/** The chat's file tab, for the dock: the file last opened (kept while another tab is in front) and whether it is open now. */
export interface ChatFileTabs {
  tab: CoordinatorFileTab | null;
  open: boolean;
  show: () => void;
  /** Close the chat's file; `keep` leaves its tab, as when another tab comes to the front. */
  close: (keep: boolean) => void;
  /** Its tab's ×: the file closes if it is open, and the tab goes. */
  remove: () => void;
}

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
  /** The tabs in full screen (the Spaces way): over the chat, the sidebar kept. A file in front is full screen with its viewer's. */
  const [wideTabs, setWideTabs] = useState(false);
  const tagSeam = useCoordinatorTags(coordinator !== null);
  // The chat's file, as a tab: opened by the route, closed with its tab kept when another tab comes to the front.
  const fileNow = pane.props.file ?? null;
  const fileKey = fileNow ? JSON.stringify(fileNow) : '';
  const [seenFile, setSeenFile] = useState('');
  const [chatTab, setChatTab] = useState<CoordinatorFileTab | null>(null);
  const keepTab = useRef(false);
  const latest = useRef({ file: fileNow, onOpenFile: pane.props.onOpenFile });
  latest.current = { file: fileNow, onOpenFile: pane.props.onOpenFile };
  const closeChatFile = useCallback((keep: boolean) => {
    if (!latest.current.file) return;
    keepTab.current = keep;
    latest.current.onOpenFile?.(null);
  }, []);
  if (fileKey !== seenFile) {
    setSeenFile(fileKey);
    if (fileNow) {
      setChatTab({ file: fileNow, name: fileNameIn(thread, fileNow.id) });
      setShowSide(true);
    } else if (!keepTab.current) setChatTab(null);
    keepTab.current = false;
  }
  const show = useCallback((next: WorkerTarget | null) => {
    closeChatFile(true);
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
  }
  if (!coordinator) return <StatusOnTop.Provider value={null}><CoordinatorRecap><PaneScopeContext.Provider value={scope}>{pane}</PaneScopeContext.Provider></CoordinatorRecap>{null}</StatusOnTop.Provider>;
  const narrow = phone || compact;
  const frontFile = fileNow ?? (target?.file && !fileNow ? target.file : null);
  // A file in front is full screen exactly when its viewer is; the button and the viewer's own switch are one.
  const wide = !narrow && (frontFile ? frontFile.view === 'full' : wideTabs);
  const toggleWide = () => {
    if (frontFile) {
      const view = wide ? ('side' as const) : ('full' as const);
      if (fileNow) pane.props.onOpenFile?.({ ...fileNow, view }, { replace: true });
      else if (target?.file) show({ ...target, file: { ...target.file, view } });
    } else setWideTabs(!wide);
  };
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
  const back = () => {
    closeChatFile(true);
    setShowSide(false);
    setWorkerFocus(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-thread-id="${CSS.escape(thread.thread_id)}"] [data-co-phone-toggle]`)?.focus());
  };
  const props = { coordinator, thread, phone, open: (id: string) => show({ id }) };
  const chatFile: ChatFileTabs = {
    tab: chatTab,
    open: !!fileNow,
    show: () => {
      if (chatTab && !fileNow) pane.props.onOpenFile?.({ ...chatTab.file, view: 'side' });
    },
    close: closeChatFile,
    remove: () => (fileNow ? closeChatFile(false) : setChatTab(null)),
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
        <PaneScopeContext.Provider value={workerFocus || covered ? { ...scope, active: false } : scope}>
          {cloneElement(pane, {
            notice, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}|coordinator|${narrow}`, speakerNames: speakers, tagSeam,
            coordinatorChat: true, onPaneFocus: () => { setWorkerFocus(false); setShowSide(false); },
            landing: landingAsk ? { messageId: landingAsk, questionKey: null, terms: [] } : pane.props.landing,
            onLanded: landingAsk ? () => setAskMessage(null) : pane.props.onLanded,
            covered: covered || pane.props.covered, parked: covered || pane.props.parked,
          })}
        </PaneScopeContext.Provider>
      </CoordinatorRecap>
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part key={coordinator.id} {...props} host={host} target={target} show={show} compact={narrow} visible={!narrow || showSide} obscured={pane.props.parked || pane.props.covered}
          chatFile={chatFile} wide={wide} onWide={toggleWide} onJumpToAsk={jumpToAsk} onCompact={setCompact} onBack={back} workerFocus={workerFocus && scope.active} onWorkerFocus={setWorkerFocus} openOutside={open} />
      </CoordinatorBoundary>
    </StatusOnTop.Provider>
  );
}

export function withCoordinator(props: ScreenProps, pane: ReactElement<PaneProps>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
