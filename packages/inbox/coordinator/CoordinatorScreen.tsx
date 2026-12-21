/** A coordinator augments the ordinary thread pane without remounting it. Its worker tabs
 * have their own focus and reading positions. The window route stays on the coordinator. */
import { ReviewCaptions } from '../parts/MessageBody/reviewCaptions';
import { ChatSources } from './QuestionSource';
import { useReview } from './useReview';
import { ReviewPart } from './coordinatorLazy';
import { isEditableTarget } from '../shortcuts/guards';
import { AgentFile, BehindChatFile, FileTools } from './fileTools';
import { cloneElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { isInboxNoGoalStart, type InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorOpened } from '../../shared/inbox/coordinator-types';
import { backTo } from '../history';
import { readRoute } from '../app/route';
import { hashOf, writeRoute } from '../app/writeRoute';
import { phoneTabs, showPhoneTabs, withoutFile, clearPhoneTabs } from './paneHistory';
import { MAIN_PANE } from '../panes/model';
import { PaneScopeContext, usePaneScope } from '../panes/scope';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ThreadPaneProps } from '../thread/paneProps';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { useCoordinatorTags } from './coordinatorTags';
import { CoordinatorBoundary, CoordinatorHeadPart, CoordinatorFirstPart, CoordinatorNoticePart, CoordinatorPassedUpPart, CoordinatorSidePart } from './coordinatorLazy';
import { passedUpOf, usePassedUpStates, type PassedUpItem } from './passedUpItems';
import { PassedUpAnswersProvider, usePassedUpAnswers } from './passedUpAnswers';
import { WorkerLinks } from './workerLinks';
import { sendAlongWith } from '../thread/replyQueue';
import { StatusOnTop } from './statusOnTop';
import { fileNameIn, tabsByCoordinator, type ChatFile, type CoordinatorFile } from './coordinatorFiles';
import type { OpenFileRef } from '../components/ReferencedFilePane';
import { usePanelOpen } from './panelOpen';
import type { InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import { CoordinatorArtifacts, useCoordinatorArtifacts } from './CoordinatorArtifacts';
import { pressArtifact } from './ArtifactStrip';

interface ScreenProps {
  thread: InboxThread;
  phone: boolean;
  host?: ThreadSlotHost;
  open: (thread: string) => void;
}

type PaneProps = Pick<ThreadPaneProps, 'notice' | 'sketchHeader' | 'sketchHeaderKey' | 'speakerNames' | 'tagSeam' | 'onToast' | 'coordinatorChat' | 'showSubagents' | 'filePress' | 'fileHost' | 'fileStacked' | 'run' | 'questionsExtra' | 'onPaneFocus' | 'covered' | 'parked' | 'landing' | 'onLanded' | 'artifacts' | 'onArtifacts' | 'file' | 'onOpenFile' | 'namedFile' | 'onOpenNamedFile' | 'headLine' | 'firstCard' | 'coordinatorArtifacts'>;

export type WorkerTarget = { id: string; messageId?: string; questionKey?: string; file?: CoordinatorFile; ref?: OpenFileRef; fileName?: string };

/** The chat's file tab: none; open (the route's `file` or `ref`, in front); behind (closed by another tab coming to the front, its tab kept). */
type ChatFileState = { state: 'none' } | ({ state: 'open' | 'behind' } & ChatFile);

function previousChatFile(id?: string): ChatFileState {
  const tab = id && tabsByCoordinator.get(id)?.chat;
  return tab ? { ...tab, state: 'behind' } : { state: 'none' };
}

/** What `open` opened is opened once per `at`, in this window; one older than this when first seen (a reload) is not. */
const OPENED_FRESH_MS = 2 * 60_000;
const openedHandled = new Map<string, string>();

export interface ChatFileTabs {
  tools?: (node: HTMLDivElement | null) => void;
  press?: React.RefObject<ThreadPaneProps['filePress'] | null>;
  mount?: (node: HTMLDivElement | null) => void;
  tab: ChatFile | null;
  open: boolean;
  show: () => void;
  remove: () => void;
}

const NO_ITEMS: readonly PassedUpItem[] = [];

function Screen({ pane, thread, phone, open, host }: ScreenProps & { pane: ReactElement<PaneProps> }) {
  const coordinator = coordinatorOfChat(useCoordinators(), thread.thread_id);
  const scope = usePaneScope();
  const away = scope.paneId === MAIN_PANE && pane.props.parked;
  const review = useReview(coordinator, thread, host, away);
  const dockOwner = away ? undefined : coordinator?.id;
  const [owner, setOwner] = useState(dockOwner);
  const [compact, setCompact] = useState(phone);
  const [fromReview, setFromReview] = useState(false);
  const [showSide, setShowSide] = useState(false);
  const [askMessage, setAskMessage] = useState<string | null>(null);
  const [target, setTarget] = useState<WorkerTarget | null>(null);
  const [workerFocus, setWorkerFocus] = useState(false);
  const [speakers, setSpeakers] = useState<ReadonlyMap<string, string> | null>(null);
  const [onTop, setOnTop] = useState<ReadonlySet<string> | null>(null);
  const [wideTabs, setWideTabs] = useState(false);
  const [panelOpen, setPanelOpen] = usePanelOpen();
  const tagSeam = useCoordinatorTags(coordinator !== null);
  const items = useMemo(() => (coordinator && !away ? passedUpOf(coordinator) : NO_ITEMS), [coordinator, away]);
  const passed = usePassedUpStates(items);
  const answers = usePassedUpAnswers(items);
  // The chat's own Send carries every card's pick too, each to the agent that asked (passedUpAnswers.ts `sendPicked`).
  const sendPicked = useRef(answers.sendPicked);
  sendPicked.current = answers.sendPicked;
  const chatOn = !!coordinator && !away;
  const artifacts = useCoordinatorArtifacts(chatOn ? coordinator : null, thread.messages.at(-1)?.created_at);
  useEffect(() => (chatOn ? sendAlongWith(thread.thread_id, () => void sendPicked.current()) : undefined), [chatOn, thread.thread_id]);
  const fileNow = pane.props.file ?? null;
  const refNow = fileNow ? null : (pane.props.namedFile ?? null);
  const fileKey = fileNow ? JSON.stringify(fileNow) : refNow ? `ref:${JSON.stringify(refNow)}` : '';
  const [seenFile, setSeenFile] = useState('');
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const press = useRef<ThreadPaneProps['filePress'] | null>(null);
  const pressFile = useCallback((name: string, open: () => void) => {
    if (press.current) press.current(name, open);
    else open();
  }, []);
  const [fileHost, setFileHost] = useState<HTMLDivElement | null>(null);
  const [chatFileTab, setChatFileTab] = useState<ChatFileState>(() => previousChatFile(dockOwner));
  const [showWorkers, setShowWorkers] = useState(0);
  const [agentFile, setAgentFile] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState<InboxCoordinatorOpened | null>(null);
  const latest = useRef({ file: fileNow, ref: refNow, onOpenFile: pane.props.onOpenFile, onOpenNamedFile: pane.props.onOpenNamedFile });
  latest.current = { file: fileNow, ref: refNow, onOpenFile: pane.props.onOpenFile, onOpenNamedFile: pane.props.onOpenNamedFile };
  const closeChatFile = useCallback((next: 'behind' | 'none') => {
    const { file, ref, onOpenFile, onOpenNamedFile } = latest.current;
    if (!file && !ref) return;
    setChatFileTab((tab) => (next === 'behind' && tab.state === 'open' ? { ...tab, state: 'behind' } : { state: 'none' }));
    if (file) onOpenFile?.(null);
    else onOpenNamedFile?.(null);
  }, []);
  if (!away && fileKey !== seenFile) {
    setSeenFile(fileKey);
    if (!fileKey) setAgentFile(null);
    if (fileNow || refNow) {
      const said = coordinator?.opened?.name;
      const named = fileNow ? fileNameIn(thread, fileNow.id) : refNow!.path.split(/[\\/]/).pop() || refNow!.path;
      const fromOpen = fileNow ? coordinator?.opened?.what.kind === 'file' && coordinator.opened.what.attachment_id === fileNow.id : coordinator?.opened?.what.kind === 'path' && coordinator.opened.what.path === refNow!.path;
      const name = fromOpen && said && named === 'File' ? said : named;
      setChatFileTab(fileNow ? { state: 'open', file: fileNow, name } : { state: 'open', ref: refNow!, name });
      setShowSide(true);
      setPanelOpen(true);
      setTarget(null);
      setWorkerFocus(false);
      setPendingOpen(null);
    } else if (chatFileTab.state === 'open') setChatFileTab({ state: 'none' });
  }
  const chat = phone && coordinator && !away ? thread.thread_id : null;
  useLayoutEffect(() => {
    if (!chat) return;
    const restore = () => {
      const route = readRoute();
      if (route.thread !== chat || route.file || route.ref) return;
      const screen = phoneTabs(chat);
      setShowSide(!!screen);
      setTarget(screen?.target ?? null);
      setWorkerFocus(!!screen?.target);
    };
    if (phoneTabs(chat)) restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [chat]);
  const show = useCallback((next: WorkerTarget | null) => {
    setFromReview(false);
    if (chat && readRoute().thread === chat) showPhoneTabs(chat, next, !!(latest.current.file || latest.current.ref));
    closeChatFile('behind');
    setPendingOpen(null);
    setAgentFile(null);
    setTarget(next);
    setShowSide(true);
    setPanelOpen(true);
    setWorkerFocus(next !== null);
  }, [chat, closeChatFile, setPanelOpen]);
  // An agent's open: never the person's focus or keys.
  const showQuiet = (next: WorkerTarget) => {
    if (phone) return show(next); // A tap on View opens a phone screen.
    closeChatFile('behind');
    setPendingOpen(null);
    setTarget(next);
    setShowSide(true);
    setPanelOpen(true);
  };
  const reveal = ({ what, name }: InboxCoordinatorOpened) => {
    if (what.kind === 'thread') return showQuiet({ id: what.thread_id });
    if (what.kind === 'path') return pane.props.onOpenNamedFile?.({ path: what.path, messageId: what.message_id });
    const file = { id: what.attachment_id, version: 'current' as const, focus: null };
    if (what.thread_id === thread.thread_id) pane.props.onOpenFile?.({ ...file, view: 'side' });
    else showQuiet({ id: what.thread_id, file, fileName: name });
  };
  const openWorker = useCallback((next: WorkerTarget) => {
    if (!coordinator?.managed.some((entry) => !entry.released_at && entry.thread_id === next.id)) return false;
    show(next);
    return true;
  }, [coordinator, show]);
  const revealLatest = useRef(reveal);
  revealLatest.current = reveal;
  const opened = coordinator?.opened ?? null;
  useEffect(() => {
    if (!coordinator || !opened || !scope.active || openedHandled.get(coordinator.id) === opened.at) return;
    openedHandled.set(coordinator.id, opened.at);
    if (!(Date.now() - Date.parse(opened.at) <= OPENED_FRESH_MS)) return;
    if (phone) setPendingOpen(opened);
    else {
      // The address restores an open file. A recent agent request must not
      // reopen a file the person already dismissed before reloading.
      if (opened.what.kind !== 'thread') {
        const key = 'ib-co-file-open-' + coordinator.id;
        try {
          if (sessionStorage.getItem(key) === opened.at) return;
          sessionStorage.setItem(key, opened.at);
        } catch { /* The in-memory receipt still covers this visit. */ }
      }
      // A tab switch hides the worker (or goal) editor. Let the person choose
      // when to leave it, just as when the dock would cover the whole chat.
      const active = document.activeElement;
      if (isEditableTarget(active) && (compact || fileHost?.closest('.ib-co-dock')?.contains(active))) {
        setPendingOpen(opened);
        return;
      }
      const { what } = opened;
      setAgentFile(what.kind === 'path' ? what.path : what.kind === 'file' ? what.attachment_id : null);
      revealLatest.current(opened);
    }
  }, [coordinator?.id, opened?.at, scope.active]); // eslint-disable-line react-hooks/exhaustive-deps
  // Park the live panels. A returning file is a background tab unless the
  // address itself opens it. Closing a tab updates the saved set immediately.
  if (owner !== dockOwner) {
    setOwner(dockOwner);
    setShowSide(false);
    setTarget(null);
    setAskMessage(null);
    setSpeakers(null);
    setOnTop(null);
    setWorkerFocus(false);
    setChatFileTab(previousChatFile(dockOwner));
    setPendingOpen(null);
    setSeenFile('');
    setAgentFile(null);
    setWideTabs(false);
  }
  // Keep the transcript at the same React position, without the header, notice
  // worker projections or dock off the page.
  if (!coordinator || away) return (
    <PassedUpAnswersProvider value={answers}>
    <AgentFile.Provider value={null}>
    <StatusOnTop.Provider value={null}>
        <PaneScopeContext.Provider value={scope}>
          <WorkerLinks.Provider value={null}>
            <BehindChatFile.Provider value={false}>
              <FileTools.Provider value={undefined}><ChatSources.Provider value={null}><ReviewCaptions.Provider value={null}>
                {away ? cloneElement(pane, { coordinatorChat: true, tagSeam }) : pane}
              </ReviewCaptions.Provider></ChatSources.Provider></FileTools.Provider>
            </BehindChatFile.Provider>
          </WorkerLinks.Provider>
        </PaneScopeContext.Provider>
      {null}
    </StatusOnTop.Provider>
    </AgentFile.Provider>
    </PassedUpAnswersProvider>
  );
  const narrow = phone || compact;
  const docked = !narrow && panelOpen;
  const wide = docked && wideTabs;
  const covered = review.active || (narrow && showSide) || wide;
  // Reveal the chat first on narrow screens. The ordinary message landing unfolds earlier messages,
  // focuses the request, and records a return position without changing the route or worker tabs.
  const landingAsk = !pane.props.artifacts && !pane.props.covered && !pane.props.parked ? askMessage : null;
  const jumpToAsk = (messageId: string) => {
    setWideTabs(false);
    if (pane.props.artifacts) pane.props.onArtifacts?.(false);
    if (chat && showSide) back(false);
    setWorkerFocus(false);
    setShowSide(false);
    setAskMessage(messageId);
  };
  const openLink = (link: WorkerTarget) => {
    if (link.id !== thread.thread_id) return openWorker(link) ? undefined : open(link.id);
    if (link.file) pane.props.onOpenFile?.({ ...link.file, view: 'side' });
    else if (link.messageId) jumpToAsk(link.messageId);
  };
  // One skipped here keeps its place: its card stays there, for a note or its Send.
  const isOpen = (p: (typeof passed)[number]) => p.state === 'waiting' || (p.state === 'answered' && answers.stays(p.item.id));
  const inPart = (part: 'open' | 'done') => passed.filter((p) => (part === 'open' ? isOpen(p) : !isOpen(p) && (p.state === 'answered' || p.state === 'replaced' || p.state === 'closed'))).map((p) => p.item);
  // The header's Artifacts: the chat's own open beside it in the panel, a thread's in its tab, an html block big where it is.
  const openArtifactRow = (row: InboxArtifactRow) => pressArtifact(row, (at) => {
    if (at.thread_id === thread.thread_id) return at.file ? pane.props.onOpenFile?.({ ...at.file, view: 'side' }) : undefined;
    if (!openWorker(at.file ? { id: at.thread_id, file: at.file, fileName: at.name } : { id: at.thread_id, messageId: at.message_id })) open(at.thread_id);
  });
  const coordinatorArtifacts = {
    count: artifacts.page?.count ?? null,
    view: (heading: React.Ref<HTMLHeadingElement>) => <CoordinatorArtifacts heading={heading} threads={artifacts.threads} page={artifacts.page} failed={artifacts.failed} refetch={artifacts.refetch} open={openArtifactRow} />,
  };
  const questionsExtra = {
    open: inPart('open').filter(answers.waits).length,
    drawn: inPart('open').length,
    done: inPart('done').length,
    draw: (part: 'open' | 'done') => (
      <CoordinatorBoundary retry={CoordinatorPassedUpPart.retry}>
        <CoordinatorPassedUpPart.Part coordinator={coordinator} items={inPart(part)} open={(id) => show({ id })} />
      </CoordinatorBoundary>
    ),
    // On screen: to its card. Folded away with the message it stands under: to that message, which unfolds.
    jump: (id: string) => {
      const item = items.find((i) => i.id === id);
      const card = document.querySelector<HTMLElement>(`[data-co-passed-up="${CSS.escape(id)}"]`);
      if (card) {
        card.scrollIntoView({ block: 'center' });
        card.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true });
      } else if (item?.from) jumpToAsk(item.from);
      return !!item;
    },
  };
  const back = (focusToggle = true) => {
    // A goal's Chat link hands focus to the message landing, even after history.back().
    const focusChat = () => focusToggle && requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-thread-id="${CSS.escape(thread.thread_id)}"] [data-co-phone-toggle]`)?.focus());
    if (chat && readRoute().thread === chat) {
      const base = withoutFile(readRoute());
      if (backTo(hashOf(base), window.history, undefined, focusChat)) return;
      // A file opened by a direct link has no chat entry underneath it.
      window.history.replaceState(clearPhoneTabs(window.history.state), '');
      writeRoute(base, { replace: true, fullMark: null });
    } else closeChatFile('behind');
    setShowSide(false);
    setWorkerFocus(false);
    focusChat();
  };
  const props = { coordinator, thread, phone, open: (id: string) => show({ id }) };
  const chatFile: ChatFileTabs = {
    mount: setFileHost, tools: setTools, press,
    tab: chatFileTab.state === 'none' ? null : chatFileTab,
    open: chatFileTab.state === 'open',
    show: () => {
      if (chatFileTab.state !== 'behind') return;
      if ('file' in chatFileTab) pane.props.onOpenFile?.({ ...chatFileTab.file, view: 'side' }, { replace: true });
      else pane.props.onOpenNamedFile?.(chatFileTab.ref);
    },
    remove: () => (fileNow || refNow ? closeChatFile('none') : setChatFileTab({ state: 'none' })),
  };
  const headLine = pendingOpen ? (
    <p className="ib-co-opened" data-co-opened="">
      <span dir="auto">{pendingOpen.name}</span> is open ·{' '}
      <button type="button" className="ib-co-opened-view" onClick={() => {
        setPendingOpen(null);
        setAgentFile(null);
        reveal(pendingOpen);
      }}>View</button>
    </p>
  ) : pane.props.headLine;
  const notice = (
    <>
      {pane.props.notice}
      <CoordinatorBoundary retry={CoordinatorNoticePart.retry}>
        <CoordinatorNoticePart.Part {...props} onSpeakers={setSpeakers} onStatusOnTop={setOnTop} onToast={pane.props.onToast} decide={host?.decideQuestion} />
      </CoordinatorBoundary>
    </>
  );
  // Its first message sits where the thread became a coordinator's chat: after the goal, or first when there is none yet.
  const messages = thread.messages;
  const noGoal = !!messages[0] && isInboxNoGoalStart(messages[0]);
  // Made by the Send that wrote its first message, or later, in a chat that was already going. (The chat may have been
  // read with only its newest messages, so how many came before does not say it.)
  const withGoal = !!messages[0] && Date.parse(coordinator.created_at) - Date.parse(messages[0].created_at) < 5_000;
  const firstCard = coordinator.welcome ? {
    after: (messages.findLast((m) => m.created_at <= coordinator.created_at) ?? messages[0])?.id,
    hides: noGoal ? messages[0]!.id : null,
    card: (
      <CoordinatorBoundary key="co-first" retry={CoordinatorFirstPart.retry}>
        <CoordinatorFirstPart.Part coordinator={coordinator} thread={thread} goal={noGoal ? 'none' : withGoal ? 'sent' : 'chat'} />
      </CoordinatorBoundary>
    ),
  } : undefined;
  const sketchHeader = (
    <>
      <CoordinatorBoundary retry={CoordinatorHeadPart.retry}>
        <CoordinatorHeadPart.Part {...props} review={review} compact={narrow} panel={!narrow && !panelOpen} run={pane.props.run} speakers={speakers} obscured={covered || pane.props.parked || pane.props.covered} showList={() => show(null)} sidebar={!!host && !phone} onToast={pane.props.onToast} />
      </CoordinatorBoundary>
      {pane.props.sketchHeader}
    </>
  );
  return (
    <PassedUpAnswersProvider value={answers}>
    <AgentFile.Provider value={agentFile}>
    <StatusOnTop.Provider value={onTop}>
        {/* The file lives in the dock but keeps its owning thread’s keys, even when the chat is covered. */}
        <PaneScopeContext.Provider value={workerFocus || (covered && !fileNow && !refNow) ? { ...scope, active: false } : scope}>
          <WorkerLinks.Provider value={openWorker}>
            <BehindChatFile.Provider value={chatFileTab.state === 'behind'}>
            <FileTools.Provider value={tools}>
              <ChatSources.Provider value={review.enabled && host?.review ? { coordinator, rows: host.review.rows, open: target => {
                if (target.id === thread.thread_id) jumpToAsk(target.messageId ?? target.id);
                else show(target);
              } } : null}>
              <ReviewCaptions.Provider value={review.captions}>{cloneElement(pane, {
                notice, firstCard, headLine, sketchHeader, sketchHeaderKey: `${pane.props.sketchHeaderKey ?? ''}|coordinator|${narrow}`, speakerNames: speakers, tagSeam,
                // A tab only needs 360px for a file. The ordinary thread split reserves 480px.
                coordinatorChat: true, showSubagents: () => { show(null); setShowWorkers(n => n + 1); },
                fileHost, filePress: narrow || covered ? undefined : pressFile, fileStacked: narrow && pane.props.fileStacked, onPaneFocus: () => { setWorkerFocus(false); setShowSide(false); },
                questionsExtra, coordinatorArtifacts,
                landing: landingAsk ? { messageId: landingAsk, questionKey: null, terms: [] } : pane.props.landing,
                onLanded: landingAsk ? () => setAskMessage(null) : pane.props.onLanded,
                covered: covered || pane.props.covered, parked: covered || pane.props.parked,
              })}</ReviewCaptions.Provider>
              </ChatSources.Provider>
            </FileTools.Provider>
            </BehindChatFile.Provider>
          </WorkerLinks.Provider>
        </PaneScopeContext.Provider>
      {review.enabled && host && <CoordinatorBoundary retry={ReviewPart.retry}>
        <ReviewPart.Part key={coordinator.id} coordinator={coordinator} thread={thread} review={review} host={host}
          open={next => {
            if (next.id === thread.thread_id) jumpToAsk(next.messageId ?? next.id);
            else { show(next); setFromReview(true); }
          }} />
      </CoordinatorBoundary>}
      <CoordinatorBoundary retry={CoordinatorSidePart.retry}>
        <CoordinatorSidePart.Part key={coordinator.id} review={review.enabled ? review : undefined} {...props} host={host} target={target} show={show} compact={narrow} visible={!review.active && (narrow ? showSide : panelOpen)} obscured={pane.props.parked || pane.props.covered}
          showWorkers={showWorkers} chatFile={chatFile} wide={wide} onWide={() => setWideTabs(!wide)} onClosePanel={narrow ? undefined : () => { setWideTabs(false); setPanelOpen(false); setWorkerFocus(false); }} onOpenPanel={narrow || review.active ? undefined : () => setPanelOpen(true)} openChatArtifact={(at) => (at.file ? pane.props.onOpenFile?.({ ...at.file, view: 'side' }) : jumpToAsk(at.message_id))} onJumpToAsk={jumpToAsk} onCompact={setCompact} onBack={() => back()} returnReview={fromReview && target ? () => {
            setFromReview(false);
            if (narrow) { review.returnAfterBack(); back(false); } else review.show(true);
          } : undefined} workerFocus={workerFocus && scope.active} onWorkerFocus={setWorkerFocus} openOutside={open} openLink={openLink} />
      </CoordinatorBoundary>
    </StatusOnTop.Provider>
    </AgentFile.Provider>
    </PassedUpAnswersProvider>
  );
}

export function withCoordinator(props: ScreenProps, pane: ReactElement<PaneProps>): ReactElement {
  return <Screen {...props} pane={pane} />;
}
