import { type ComponentProps, useImperativeHandle, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import { tabDetails } from '../similarNames';
import { titleOf } from '../components/rowParts';
import { Arrows12, ArrowsContract12, Pierre } from '@plannotator/ui/components/space/pierre';
import { SpaceFileIcon, SpaceTabs, spaceTabPanelProps, type SpaceTab } from '@plannotator/ui/components/space';
import { PanelSteps, usePanelSteps } from './coordinatorStepChanges';
import { MachineGraph } from './MachineGraph';
import { machinePlaces } from './machinePlaces';
import { CoordinatorList } from './CoordinatorList';
import { DRAW_ALL } from './VisibleRows';
import { usePanelSubagents } from './panelSubagents';
import { CoordinatorWorker, WorkerHistory } from './CoordinatorWorker';
import { heldEntries, type CoordinatorLines } from './useCoordinatorLines';
import type { ChatFileTabs, WorkerTarget } from './CoordinatorScreen';
import { fileKindOf, sameFile, tabsByCoordinator, type CoordinatorFileTab } from './coordinatorFiles';
import { viewerClosesBack } from '../app/decideViewer';
import { useFullFileBack } from './fullFileBack';
import { paneGutters } from '../stack';
import { COORDINATOR_SPLIT } from './coordinatorRoom';
import { CoordinatorDockEdge } from './CoordinatorDockEdge';
import { CoordinatorPick } from './CoordinatorPick';
import { dockTabs, fixedTabsGuess, tabCapacity, type TabCapacity } from './dockTabs';
import { afterPaint } from '../afterPaint';
import { hasCommandModifier, isComposingKey, isEditableTarget, keyTarget } from '../shortcuts/guards';
import { FileTools } from './fileTools';
import { WorkerHeader } from './workerHeader';
import { agentAppWords, agentPlaceWords, PlacedHostMark } from '../agents/AgentPlace';

import { GoalPage } from './GoalPage';
import { goalAnswers, type GoalAnswer } from './goalAnswers';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import { Tip } from '../components/Tip';
import { CoordinatorContext } from './context';
import { PanelRightIcon } from './PanelIcon';
import { ArtifactStrip, type StripOpen } from './ArtifactStrip';
import { useDockMotion } from './dockMotion';

const GOAL = 'goal:';
const THREADS = 'threads';
const CONTEXT = 'context';
/** Chats whose panel shows Context: the page it opens replaces the panel, and Back to chat finds Context again. */
const onContextChats = new Set<string>();
const FILE = 'file:';

const fileTab = (key: string, file: { name: string }): SpaceTab => ({ key, label: file.name, mono: true, closable: true, icon: <SpaceFileIcon path={file.name} kind={fileKindOf(file.name)} size={12} /> });

/** Only the strip draws on the press. Keep the current panel in place until the route takes
 * over. A later press replaces this one, and leaving the dock cancels it. */
function DockStrip({ press, strip, capacity, details, fixed, active, onOpen, onClose, ...props }: Omit<ComponentProps<typeof SpaceTabs>, 'tabs'> & {
  press: ChatFileTabs['press'];
  strip: SpaceTab[];
  capacity: TabCapacity;
  details?: ReadonlyMap<string, string>;
  fixed: number;
}) {
  const [pending, setPending] = useState<{ name: string; open: () => void; href: string; returning?: boolean } | null>(null);
  // A second key can arrive in the same task, before the strip has committed.
  const pressing = useRef(false);
  useImperativeHandle(press, () => (name: string, open: () => void) => {
    pressing.current = true;
    setPending({ name, open, href: window.location.href });
  }, []);
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!pressing.current || isComposingKey(event)) return;
      if (event.key !== 'Escape') {
        if (hasCommandModifier(event) || isEditableTarget(keyTarget(event))) return;
        if (event.key !== 'Enter' && event.key.length !== 1 && !(event.shiftKey && event.key === 'F10')) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        pressing.current = false;
        setPending(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useLayoutEffect(() => {
    if (!pending) {
      pressing.current = false;
      return;
    }
    return afterPaint(() => {
      setPending(null);
      if (window.location.href === pending.href) pending.open();
    });
  }, [pending]);
  // The old panel is still painted under the selected file tab. It must
  // not receive a press intended for the file while the route catches up.
  useLayoutEffect(() => {
    if (!pending) return;
    const panel = document.getElementById(spaceTabPanelProps(props.idPrefix, active).id);
    if (!panel || panel.inert) return;
    panel.inert = true;
    return () => { panel.inert = false; };
  }, [pending, props.idPrefix, active]);
  const key = FILE + 'chat';
  const shown = pending ? [...strip.filter(t => t.key !== key), fileTab(key, pending)] : strip;
  const selected = pending ? key : active;
  return <SpaceTabs {...props} active={selected} tabs={dockTabs(shown, selected, capacity, details, fixed)}
    onOpen={id => {
      if (pending && id === key) return;
      // Taking the press back is not a second press on Threads (scroll to top).
      if (pending && id === active) return setPending(null);
      // Reopening a kept file can take a layout pass too. Keep the same
      // cancellation window as a fresh press until the route takes over.
      if (id === key && active !== key) {
        const tab = strip.find(t => t.key === key);
        if (tab) {
          pressing.current = true;
          return setPending({ name: tab.label, open: () => onOpen(key), href: window.location.href, returning: true });
        }
      }
      setPending(null);
      onOpen(id);
    }}
    onClose={id => {
      setPending(null);
      if (!pending || pending.returning || id !== key) onClose?.(id);
    }} />;
}

export interface TabsProps {
  showWorkers?: number;
  host?: ThreadSlotHost;
  target: WorkerTarget | null;
  show: (next: WorkerTarget | null) => void;
  compact: boolean;
  visible: boolean;
  obscured?: boolean;
  onCompact: (compact: boolean) => void;
  onBack: () => void;
  returnReview?: () => void;
  review?: import('./useReview').Review;
  onJumpToAsk?: (messageId: string) => void;
  workerFocus: boolean;
  onWorkerFocus: (active: boolean) => void;
  openOutside: (id: string) => void;
  /** What a goal links: in the chat, in one of its threads, or elsewhere in the Inbox. */
  openLink?: (target: WorkerTarget) => void;
  chatFile?: ChatFileTabs;
  wide?: boolean;
  onWide?: () => void;
  /** Beside the chat on a computer: the panel toggle closes and opens it. */
  onClosePanel?: () => void;
  onOpenPanel?: () => void;
  /** A strip artifact in the chat itself (a worker's opens in its tab). */
  openChatArtifact?: StripOpen;
}

interface DockProps extends TabsProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  lines: CoordinatorLines;
  phone: boolean;
}

/** The list stays mounted under worker tabs, including its open disclosure and scroll position.
 * The width that matters is what's left beside the sidebar, even when the dock itself is hidden. */
export function CoordinatorTabs({ showWorkers, coordinator, thread, lines, host, target, show, compact, visible, obscured, phone,
  onCompact, onBack, returnReview, review, onJumpToAsk, workerFocus, onWorkerFocus, openOutside, openLink, chatFile, wide = false, onWide, onClosePanel, onOpenPanel, openChatArtifact }: DockProps) {
  const dock = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  // Beside the chat the panel opens and closes on the sidebar's motion; narrow, it replaces the chat at once.
  const onScreen = useDockMotion(compact || visible, dock, inner);
  const fixed = CoordinatorContext ? 2 : 1;
  const [capacity, setCapacity] = useState<TabCapacity>(1);
  // The fixed tabs' drawn width with the gap after each; kept while they are hidden so hiding them never frees their room.
  const fixedDrawn = useRef(0);
  const fixedWidth = (list: HTMLElement) => {
    const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
    const tabs = [...list.children].slice(0, fixed) as HTMLElement[];
    const drawn = tabs.reduce((sum, tab) => sum + (tab.offsetWidth ? tab.offsetWidth + gap : 0), 0);
    if (tabs.length === fixed && tabs.every((tab) => tab.offsetWidth)) fixedDrawn.current = drawn;
    return fixedDrawn.current || fixedTabsGuess(fixed);
  };
  const [tight, setTight] = useState(phone);
  // Below this the open thread's own tab needs the room Full screen would take; a file keeps it (as before the panel bar).
  const [narrow, setNarrow] = useState(false);
  const shrinkable = useRef(false); // the selected tab may shrink to a few letters
  const remeasure = useRef<() => void>(undefined);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [tabs, setTabs] = useState<string[]>(() => tabsByCoordinator.get(coordinator.id)?.tabs ?? []);
  const [workerFiles, setWorkerFiles] = useState<ReadonlyMap<string, CoordinatorFileTab>>(() => tabsByCoordinator.get(coordinator.id)?.workerFiles ?? new Map());
  const chatOpen = !!chatFile?.open;
  const id = target?.id;
  const fileOf = target?.file;
  const refOf = target?.ref;
  const fileTabOf: CoordinatorFileTab | null = fileOf ? { file: fileOf, name: target.fileName ?? 'File' } : refOf ? { ref: refOf, name: target.fileName ?? 'File' } : null;
  if (target?.id && fileTabOf && !sameFile(workerFiles.get(target.id), fileTabOf)) setWorkerFiles(new Map(workerFiles).set(target.id, fileTabOf));
  const onWorkerFile = !!fileTabOf;
  // A closing panel keeps drawing what it showed until the close settles.
  const viewing = (compact ? visible : onScreen) && !obscured;
  const dockId = `ib-co-dock-${useId()}`;
  // Beside the chat only: full width (narrow, a phone, full screen) has nothing to resize.
  const beside = !compact && !wide;
  const toggle = !compact && !!onClosePanel && !!onOpenPanel;
  useLayoutEffect(() => {
    const parent = dock.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const list = dock.current?.querySelector<HTMLElement>('.ib-co-tabs [role="tablist"]');
    const measure = () => {
      if (list?.clientWidth) setCapacity(tabCapacity(list.clientWidth, phone, fixedWidth(list), shrinkable.current));
      if (parent.clientWidth) onCompact(parent.clientWidth - paneGutters() < COORDINATOR_SPLIT);
      // The held content's width: a closing panel keeps its tabs as they were.
      const width = inner.current?.clientWidth;
      if (width) {
        setTight(phone && width < 370);
        setNarrow(!phone && width < 400);
      }
    };
    remeasure.current = measure;
    measure();
    const observer = new ResizeObserver(measure);
    // From the next frame: this can mount while the browser tells sizes inside the chat, and a wider part watched then
    // is a page error in WebKit ("ResizeObserver loop completed with undelivered notifications").
    const watched = [parent, list, inner.current];
    const frame = requestAnimationFrame(() => watched.forEach((el) => el && observer.observe(el)));
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [onCompact, phone, fixed]);

  const goals = useMemo(() => new Map(coordinator.asks?.map(goal => [GOAL + goal.key, goal])), [coordinator.asks]);
  useLayoutEffect(() => {
    const held = new Set(heldEntries(coordinator).map((e) => e.thread_id));
    for (const key of goals.keys()) held.add(key);
    if ([...workerFiles.keys()].some((owner) => !held.has(owner))) setWorkerFiles(new Map([...workerFiles].filter(([owner]) => held.has(owner))));
    if (id && !held.has(id)) show(null);
    if ((id && held.has(id) && !tabs.includes(id)) || tabs.some((t) => !held.has(t))) {
      const next = tabs.filter((t) => held.has(t));
      if (id && held.has(id) && !next.includes(id)) next.push(id);
      setTabs(next);
    }
  }, [coordinator, id, tabs, show, workerFiles, goals]);

  useLayoutEffect(() => {
    if (!viewing) return;
    const tab = dock.current?.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][aria-selected="true"]');
    // Only from the person's own place in the dock (or nowhere): an agent's open must not take their focus.
    const from = document.activeElement;
    if ((id || compact || chatOpen || from?.closest('.ib-co-tabs')) && (!from || from === document.body || dock.current?.contains(from))) tab?.focus({ preventScroll: true });
  }, [id, onWorkerFile, chatOpen, viewing, compact, tabs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (key: string) => {
    setTabs(tabs.filter((t) => t !== key));
    if (workerFiles.has(key)) {
      const next = new Map(workerFiles);
      next.delete(key);
      setWorkerFiles(next);
    }
    if (id === key) show(null);
    requestAnimationFrame(() => {
      const root = dock.current;
      const row = id === key && root?.querySelector<HTMLButtonElement>(goals.has(key) ? `[data-co-ask="${CSS.escape(key.slice(GOAL.length))}"]` : `[data-co-row="${CSS.escape(key)}"]`);
      (row || root?.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][aria-selected="true"]'))?.focus();
    });
  };

  const closeFile = useFullFileBack(thread.thread_id, !phone, target, show, (owner: string) => {
    const next = new Map(workerFiles);
    next.delete(owner);
    setWorkerFiles(next);
    if (id === owner) show({ id: owner });
  });
  const chatTab = chatFile?.tab ?? null;
  useLayoutEffect(() => {
    if (!tabs.length && !chatTab) tabsByCoordinator.delete(coordinator.id);
    else tabsByCoordinator.set(coordinator.id, { tabs, workerFiles, chat: chatTab });
  }, [coordinator.id, tabs, workerFiles, chatTab]);

  const askedAt = useMemo(() => new Map(thread.messages.map((m) => [m.id, m.created_at])), [thread.messages]);
  const askAnswers = useMemo(() => goalAnswers(coordinator.asks ?? [], thread), [coordinator.asks, thread]);
  const showMessage = (at: GoalAnswer) => (openLink ?? show)({ id: at.thread_id, messageId: at.message_id });
  const onFile = chatOpen || !!(id && onWorkerFile);
  const [onContext, setOnContextState] = useState(() => onContextChats.has(thread.thread_id));
  const setOnContext = (on: boolean) => {
    if (on) onContextChats.add(thread.thread_id);
    else onContextChats.delete(thread.thread_id);
    setOnContextState(on);
  };
  // Opening a thread or file leaves Context; closing it comes back to Threads.
  if (onContext && (id || chatOpen)) setOnContext(false);
  const context = !!CoordinatorContext && onContext && !id && !chatOpen;
  const listBeside = wide && !onFile && !context;
  const listShown = viewing && !chatOpen && !context && (!id || listBeside);
  const panelSteps = usePanelSteps(lines.byId, listShown, host?.stepsBus.subscribe);
  // A newly opened chat paints before a long list mounts: an update from a frame callback renders after that frame.
  // The dock already reserves its width and listens for steps. Rows never unmount on a later resize or edit.
  const [listReady, setListReady] = useState(() => phone || !beside || !!target || lines.lines.length <= DRAW_ALL);
  useLayoutEffect(() => {
    if (listReady) return;
    const frame = requestAnimationFrame(() => setListReady(true));
    return () => cancelAnimationFrame(frame);
  }, [listReady]);
  const ownSubagents = usePanelSubagents(coordinator, listShown);
  const places = useMemo(() => machinePlaces(lines.lines), [lines.lines]);
  const [filter, setFilter] = useState<string | null>(null);
  useLayoutEffect(() => { if (showWorkers) setFilter(null); }, [showWorkers]);
  const selectedPlace = places.length > 1 ? places.find((p) => p.key === filter) : undefined;
  if (filter && !selectedPlace) setFilter(null);
  // They run where the coordinator does.
  const subagents = !selectedPlace || selectedPlace.key === (coordinator.machine ? `machine:${coordinator.machine}` : 'local') ? ownSubagents : undefined;
  // The coordinator points at a thread the choice hides: all threads again, so its row is there to scroll to.
  const pointed = coordinator.pointed;
  const [pointSeen, setPointSeen] = useState(pointed?.at ?? null);
  if (pointed && pointed.at !== pointSeen) {
    setPointSeen(pointed.at);
    if (selectedPlace && !selectedPlace.threads.has(pointed.thread_id)) setFilter(null);
  }

  const prefix = `co-${coordinator.id}`;
  const agentOf = (key: string) => {
    const line = lines.byId.get(key);
    if (!line) return null;
    const at = { agent: line.thread.agent, machine: line.machine };
    const label = [agentAppWords(at.agent), agentPlaceWords(at)].filter(Boolean).join(' · ');
    if (!label) return null;
    return <span className="ib-co-location" title={label}>
      <span className="ib-co-agent" aria-hidden="true"><PlacedHostMark {...at} /></span>
      <span className="ib-sr">{label}</span>
    </span>;
  };
  const strip: SpaceTab[] = [
    { key: THREADS, label: 'Threads' },
    ...(CoordinatorContext ? [{ key: CONTEXT, label: 'Context' }] : []),
    ...tabs.flatMap((key): SpaceTab[] => {
      const goal = goals.get(key);
      if (goal) return [{ key, label: goal.name, closable: true, icon: <StepIcon status={goal.state === 'complete' ? 'done' : goal.state === 'open' ? 'todo' : 'doing'} /> }];
      const line = lines.byId.get(key);
      const file = workerFiles.get(key);
      const thread: SpaceTab = { key, icon: agentOf(key) ?? undefined, label: line ? titleOf(line.row) : 'Thread', closable: true };
      return file ? [thread, fileTab(`${FILE}${key}`, file)] : [thread];
    }),
    ...(chatTab ? [fileTab(`${FILE}chat`, chatTab)] : []),
  ];
  const details = typeof capacity === 'number' && capacity > strip.length - fixed ? undefined : tabDetails(tabs.flatMap((key) => {
    const line = lines.byId.get(key);
    return line ? [{ id: key, name: titleOf(line.row), project: line.row.project?.name }] : [];
  }));
  const active = chatOpen ? `${FILE}chat` : id && onWorkerFile ? `${FILE}${id}` : (id ?? (context ? CONTEXT : THREADS));
  // Full screen is the Inbox's look: the list beside the open thread. With none open yet, the first one opens.
  const toggleWide = () => {
    if (!wide && !id && !chatOpen && !context) {
      const first = lines.groups.find((g) => g.lines.length)?.lines[0]?.id;
      if (first) show({ id: first });
    }
    onWide?.();
  };
  // Full screen holds a thread, a file or Context; closing the last of them brings the chat back.
  useLayoutEffect(() => { if (wide && !onFile && !id && !context) onWide?.(); }, [wide, onFile, id, context]); // eslint-disable-line react-hooks/exhaustive-deps
  const canWide = onFile || (id ? !narrow : context || lines.lines.length > 0);
  // Only a tab whose ending names its platform or project must keep room for that ending; the others shrink.
  const activeTab = strip.find((t) => t.key === active);
  const shrinks = !activeTab || (!details?.has(active) && !(!activeTab.mono && activeTab.label.includes(' · ')));
  shrinkable.current = shrinks;
  // Before paint: the observer answers a frame late, which draws a new width with the old width's tab count. `narrow`
  // is here because it shows or hides Full screen, which changes the strip's room again.
  useLayoutEffect(() => remeasure.current?.(), [shrinks, active, onFile, wide, narrow, canWide, strip.length]);
  const openArtifact: StripOpen = (at) => {
    if (at.thread_id === thread.thread_id) return openChatArtifact?.(at);
    if (!lines.byId.has(at.thread_id)) return openOutside(at.thread_id);
    show(at.file ? { id: at.thread_id, file: at.file, fileName: at.name } : { id: at.thread_id, messageId: at.message_id });
  };
  const openTab = (key: string) => {
    setOnContext(key === CONTEXT);
    if (key === CONTEXT) return show(null);
    if (key === THREADS) {
      // Return from the Asks section in one press. Returning from a worker tab keeps the list's place.
      if (active === THREADS) dock.current?.querySelector('.ib-co-scroll')?.scrollTo?.({ top: 0 });
      return show(null);
    }
    if (key === `${FILE}chat`) return chatFile?.show();
    if (key.startsWith(FILE)) {
      const owner = key.slice(FILE.length);
      const file = workerFiles.get(owner);
      return file ? show({ id: owner, ...('file' in file ? { file: file.file } : { ref: file.ref }), fileName: file.name }) : undefined;
    }
    show({ id: key });
  };
  const closeTab = (key: string) => {
    if (key === `${FILE}chat`) return chatFile?.remove();
    if (key.startsWith(FILE)) return closeFile(key.slice(FILE.length));
    close(key);
  };

  return (
    <div ref={dock} id={dockId} className="ib-co-dock" hidden={compact && !visible} data-worker-active={viewing && (compact || workerFocus || chatOpen) || undefined} data-compact={compact || undefined}
      data-co-file={chatOpen ? 'chat' : onWorkerFile ? 'worker' : undefined} data-co-wide={wide || undefined} data-co-beside={listBeside && id ? '' : undefined}>
      {beside && <CoordinatorDockEdge key={onFile ? 'file' : 'threads'} file={onFile} controls={dockId} />}
      {/* One toggle at the window's right edge, open or closed, as the sidebar's stays at the left. */}
      {toggle && (
        <div className="ib-co-paneltoggle">
          <Tip content={visible ? 'Hide panel' : 'Show panel'}>
            <button type="button" className="ib-co-wide" aria-label={visible ? 'Hide panel' : 'Show panel'} aria-controls={dockId} onClick={visible ? onClosePanel : onOpenPanel} data-co-panel-toggle="">
              <PanelRightIcon size={15} />
            </button>
          </Tip>
        </div>
      )}
      <div ref={inner} className="ib-co-dockin" hidden={!compact && !onScreen}>
      <nav className="ib-co-tabs" aria-label="Coordinator threads" data-co-fixed={fixed}>
        {returnReview ? <button type="button" className="ib-co-btn" onClick={returnReview}>Review</button> : compact && <button type="button" className="ib-co-btn" onClick={onBack}>‹ Chat</button>}
        <DockStrip press={chatFile?.press} strip={strip} capacity={capacity} details={details} fixed={fixed} active={active} idPrefix={prefix} onOpen={openTab} onClose={closeTab}
          trailing={<>
            {strip.length > fixed + 1 && (
              <CoordinatorPick label={`${strip.length - fixed} open tabs`} summary={strip.length - fixed} value={active}
                options={strip.map(tab => ({ value: tab.key, label: tab.label, mark: tab.icon }))}
                onChange={(key) => {
                  openTab(key);
                  requestAnimationFrame(() => dock.current?.querySelector<HTMLElement>('.ib-co-tabs [aria-selected="true"]')?.focus());
                }} />
            )}
            <div className="ib-co-tools-slot" ref={chatOpen ? chatFile?.tools : setSlot} />
            {(active === THREADS || listBeside) && viewing && places.length > 1 && <MachineGraph places={places} chosen={selectedPlace} phone={phone} onPick={(key) => setFilter(key === filter ? null : key)} />}
            {!compact && onWide && canWide && (
              <Tip content={wide ? 'Show chat' : 'Full screen'}>
                <button type="button" className="ib-co-wide" aria-label={wide ? 'Show chat' : 'Full screen'} aria-pressed={wide} onClick={toggleWide} data-co-wide-toggle="" data-co-panel-full="">
                  <Pierre icon={wide ? ArrowsContract12 : Arrows12} />
                  {wide && <span className="ib-co-wide-l">Show chat</span>}
                </button>
              </Tip>
            )}
            {toggle && <span className="ib-co-toggleroom" aria-hidden="true" />}
          </>} />
      </nav>
      <div className="ib-co-panel" hidden={chatOpen || context || (!!id && !listBeside)} data-co-list={listBeside ? 'beside' : undefined} {...spaceTabPanelProps(prefix, THREADS)}>
        <PanelSteps.Provider value={panelSteps}>
          {listReady && <CoordinatorList review={review} direct={listBeside ? (id ?? '') : undefined}
            strip={<ArtifactStrip coordinator={coordinator} lines={lines} chatAt={thread.messages.at(-1)?.created_at} visible={listShown} open={openArtifact} />} showWorkers={showWorkers} subagents={subagents} onJumpToMessage={onJumpToAsk}
            selectedPlace={selectedPlace} coordinator={coordinator} lines={lines} onJumpToAsk={onJumpToAsk && ((_, key) => show({ id: GOAL + key }))} askAnswers={askAnswers} askedAt={askedAt} onShowMessage={showMessage} onOpen={(key) => show({ id: key })}
            history={(line) => <WorkerHistory line={line} open={show} decide={host?.decideQuestion} visible={listShown} />} />}
        </PanelSteps.Provider>
      </div>
      {CoordinatorContext && (
        <div className="ib-co-panel" hidden={!context} {...spaceTabPanelProps(prefix, CONTEXT)}>
          <CoordinatorContext coordinator={coordinator} thread={thread} visible={viewing && context} phone={phone} />
        </div>
      )}
      <div className="ib-co-panel" ref={chatFile?.mount} hidden={!chatOpen} {...spaceTabPanelProps(prefix, `${FILE}chat`)} />
      {tabs.map((key) => {
        const line = lines.byId.get(key);
        const selected = key === id;
        const goal = goals.get(key);
        if (goal) return (
          <div key={key} className="ib-co-panel" hidden={!selected} {...spaceTabPanelProps(prefix, key)}>
            <RegionBoundary name="Goal" resetKey={key} onClose={() => close(key)} closeLabel="Back to Threads">
              <GoalPage coordinator={coordinator} goal={goal} chat={thread} lines={lines} active={selected && viewing}
                jump={message => onJumpToAsk?.(message)} open={openLink ?? show} />
            </RegionBoundary>
          </div>
        );
        return (
          <div key={key} className="ib-co-panel ib-co-worker" hidden={!selected} data-co-file={selected && onWorkerFile ? '' : undefined} {...spaceTabPanelProps(prefix, selected && onWorkerFile ? `${FILE}${key}` : key)}>
            {host && line ? (
              <RegionBoundary name="Worker thread" resetKey={key} onClose={() => close(key)} closeLabel="Back to Threads">
                <FileTools.Provider value={selected && onWorkerFile && viewing ? slot : null}>
                  <WorkerHeader.Provider value={{ tight, slot: active === key && viewing ? slot : null }}>
                    <CoordinatorWorker host={host} line={line} phone={phone} target={selected ? target : null}
                      visible={viewing && selected} active={viewing && selected && workerFocus} onFocus={() => onWorkerFocus(true)}
                      close={() => close(key)} file={selected ? (fileOf ?? null) : null} namedFile={selected ? (refOf ?? null) : null}
                      openFile={(file, name) => (file ? show({ id: key, file, fileName: name }) : viewerClosesBack(key) || closeFile(key))}
                      openNamedFile={(ref, name) => (ref ? show({ id: key, ref, fileName: name }) : closeFile(key))} />
                  </WorkerHeader.Provider>
                </FileTools.Provider>
              </RegionBoundary>
            ) : <button className="ib-co-btn" type="button" onClick={() => openOutside(key)}>Open in Inbox</button>}
          </div>
        );
      })}
      </div>
    </div>
  );
}
