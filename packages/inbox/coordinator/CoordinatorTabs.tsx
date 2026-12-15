import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import { titleOf } from '../components/rowParts';
import { Arrows12, ArrowsContract12, Pierre } from '@plannotator/ui/components/space/pierre';
import { SpaceFileIcon, SpaceTabs, spaceTabPanelProps, type SpaceTab } from '@plannotator/ui/components/space';
import { PanelSteps, usePanelSteps } from './coordinatorStepChanges';
import { MachineGraph } from './MachineGraph';
import { machinePlaces } from './machinePlaces';
import { CoordinatorList } from './CoordinatorList';
import { CoordinatorWorker, WorkerHistory } from './CoordinatorWorker';
import { heldEntries, type CoordinatorLines } from './useCoordinatorLines';
import type { ChatFileTabs, WorkerTarget } from './CoordinatorScreen';
import { fileKindOf, type CoordinatorFileTab } from './coordinatorFiles';
import { COORDINATOR_SPLIT } from './coordinatorRoom';
import { CoordinatorDockEdge } from './CoordinatorDockEdge';

import { WorkerHeader } from './workerHeader';
import { agentAppWords, agentPlaceWords, PlacedHostMark } from '../agents/AgentPlace';

const THREADS = 'threads';
const FILE = 'file:';

export interface TabsProps {
  host?: ThreadSlotHost;
  target: WorkerTarget | null;
  show: (next: WorkerTarget | null) => void;
  compact: boolean;
  visible: boolean;
  obscured?: boolean;
  onCompact: (compact: boolean) => void;
  onBack: () => void;
  onJumpToAsk?: (messageId: string) => void;
  workerFocus: boolean;
  onWorkerFocus: (active: boolean) => void;
  openOutside: (id: string) => void;
  chatFile?: ChatFileTabs;
  wide?: boolean;
  onWide?: () => void;
}

interface DockProps extends TabsProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  lines: CoordinatorLines;
  phone: boolean;
}

/** The list stays mounted under worker tabs, including its open disclosure and scroll position.
 * The width that matters is what's left beside the sidebar, even when the dock itself is hidden. */
export function CoordinatorTabs({ coordinator, lines, host, target, show, compact, visible, obscured, phone,
  onCompact, onBack, onJumpToAsk, workerFocus, onWorkerFocus, openOutside, chatFile, wide = false, onWide }: DockProps) {
  const dock = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [layout] = useState<'scroll' | 'tabs'>(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('workerHeader') === 'scroll' ? 'scroll' : 'tabs');
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [workerFiles, setWorkerFiles] = useState<ReadonlyMap<string, CoordinatorFileTab>>(new Map());
  const chatOpen = !!chatFile?.open;
  const id = target?.id;
  const fileOf = target?.file;
  if (target?.id && target.file && workerFiles.get(target.id)?.file !== target.file) {
    setWorkerFiles(new Map(workerFiles).set(target.id, { file: target.file, name: target.fileName ?? 'File' }));
  }
  const viewing = visible && !obscured;
  const dockId = `ib-co-dock-${useId()}`;
  // Beside the chat only: full width (narrow, a phone, full screen) has nothing to resize, and an open file takes its own wider room.
  const beside = !compact && !wide && !chatOpen && !fileOf;
  useLayoutEffect(() => {
    const parent = dock.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const measure = () => { if (parent.clientWidth) onCompact(parent.clientWidth < COORDINATOR_SPLIT); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [onCompact]);

  // Only the chat file viewer needs dock coordinates. Each property inherits down
  // the whole transcript, so read all the geometry before writing any of them.
  useLayoutEffect(() => {
    if (!chatOpen) return;
    const strip = nav.current;
    const box = dock.current;
    const main = box?.parentElement;
    if (!strip || !box || !main || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = box;
      const header = strip.offsetHeight;
      main.style.setProperty('--co-file-top', `${offsetTop + header}px`);
      main.style.setProperty('--co-file-left', `${offsetLeft}px`);
      main.style.setProperty('--co-file-w', `${offsetWidth}px`);
      main.style.setProperty('--co-file-h', `${Math.max(0, offsetHeight - header)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    observer.observe(box);
    observer.observe(main);
    return () => {
      observer.disconnect();
      for (const name of ['--co-file-top', '--co-file-left', '--co-file-w', '--co-file-h']) main.style.removeProperty(name);
    };
  }, [chatOpen]);

  useLayoutEffect(() => {
    const held = new Set(heldEntries(coordinator).map((e) => e.thread_id));
    if ([...workerFiles.keys()].some((owner) => !held.has(owner))) setWorkerFiles(new Map([...workerFiles].filter(([owner]) => held.has(owner))));
    if (id && !held.has(id)) show(null);
    if ((id && held.has(id) && !tabs.includes(id)) || tabs.some((t) => !held.has(t))) {
      const next = tabs.filter((t) => held.has(t));
      if (id && held.has(id) && !next.includes(id)) next.push(id);
      setTabs(next);
    }
  }, [coordinator, id, tabs, show, workerFiles]);

  useLayoutEffect(() => {
    if (!viewing) return;
    const tab = dock.current?.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][aria-selected="true"]');
    // Only from the person's own place in the dock (or nowhere): an agent's open must not take their focus.
    const from = document.activeElement;
    if ((id || compact || chatOpen) && (!from || from === document.body || dock.current?.contains(from))) tab?.focus({ preventScroll: true });
  }, [id, !!fileOf, chatOpen, viewing, compact, tabs.length]); // eslint-disable-line react-hooks/exhaustive-deps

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
      const row = id === key && root?.querySelector<HTMLButtonElement>(`[data-co-row="${CSS.escape(key)}"]`);
      (row || root?.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][aria-selected="true"]'))?.focus();
    });
  };

  const closeFile = (owner: string) => {
    const next = new Map(workerFiles);
    next.delete(owner);
    setWorkerFiles(next);
    if (id === owner) show({ id: owner });
  };
  const chatTab = chatFile?.tab ?? null;

  const panelSteps = usePanelSteps(lines.byId, viewing && !id && !chatOpen, host?.stepsBus.subscribe);
  const places = useMemo(() => machinePlaces(lines.lines), [lines.lines]);
  const [filter, setFilter] = useState<string | null>(null);
  const selectedPlace = places.length > 1 ? places.find((p) => p.key === filter) : undefined;
  if (filter && !selectedPlace) setFilter(null);
  // The coordinator points at a thread the choice hides: all threads again, so its row is there to scroll to.
  const pointed = coordinator.pointed;
  const [pointSeen, setPointSeen] = useState(pointed?.at ?? null);
  if (pointed && pointed.at !== pointSeen) {
    setPointSeen(pointed.at);
    if (selectedPlace && !selectedPlace.threads.has(pointed.thread_id)) setFilter(null);
  }

  const prefix = `co-${coordinator.id}`;
  const fileTab = (key: string, file: { name: string }): SpaceTab => ({ key, label: file.name, mono: true, closable: true, icon: <SpaceFileIcon path={file.name} kind={fileKindOf(file.name)} size={12} /> });
  const agentOf = (key: string, words = false) => {
    const line = lines.byId.get(key);
    if (!line) return null;
    const at = { agent: line.thread.agent, machine: line.machine };
    const label = [agentAppWords(at.agent), agentPlaceWords(at)].filter(Boolean).join(' · ');
    if (!label) return null;
    return <span className="ib-co-location" title={label}>
      <span className="ib-co-agent" aria-hidden="true"><PlacedHostMark {...at} /></span>
      <span className={words ? 'ib-co-place' : 'ib-sr'}>{label}</span>
    </span>;
  };
  const strip: SpaceTab[] = [
    { key: THREADS, label: 'Threads', name: (className) => <span className={className}>Threads <span className="ib-co-n">{selectedPlace?.threads.size ?? lines.lines.length}</span></span> },
    ...tabs.flatMap((key) => {
      const line = lines.byId.get(key);
      const file = workerFiles.get(key);
      const thread: SpaceTab = { key, icon: layout === 'tabs' && line ? agentOf(key) ?? undefined : undefined, label: line ? titleOf(line.row) : 'Thread', closable: true };
      return file ? [thread, fileTab(`${FILE}${key}`, file)] : [thread];
    }),
    ...(chatTab ? [fileTab(`${FILE}chat`, chatTab)] : []),
  ];
  const active = chatOpen ? `${FILE}chat` : id && fileOf ? `${FILE}${id}` : (id ?? THREADS);
  const openTab = (key: string) => {
    if (key === THREADS) return show(null);
    if (key === `${FILE}chat`) return chatFile?.show();
    if (key.startsWith(FILE)) {
      const owner = key.slice(FILE.length);
      const file = workerFiles.get(owner);
      return file ? show({ id: owner, file: file.file, fileName: file.name }) : undefined;
    }
    show({ id: key });
  };
  const closeTab = (key: string) => {
    if (key === `${FILE}chat`) return chatFile?.remove();
    if (key.startsWith(FILE)) return closeFile(key.slice(FILE.length));
    close(key);
  };

  return (
    <div ref={dock} id={dockId} className="ib-co-dock" hidden={!visible} data-worker-active={viewing && (compact || workerFocus || chatOpen) || undefined} data-compact={compact || undefined}
      data-co-file={chatOpen ? 'chat' : fileOf ? 'worker' : undefined} data-co-wide={wide || undefined}>
      {beside && <CoordinatorDockEdge controls={dockId} />}
      <nav ref={nav} className="ib-co-tabs" aria-label="Coordinator threads">
        {(compact || wide) && <button type="button" className="ib-co-btn" onClick={compact ? onBack : () => {
          onWide?.();
          requestAnimationFrame(() => dock.current?.querySelector<HTMLButtonElement>('[data-co-wide-toggle]')?.focus());
        }}>‹ Chat</button>}
        <SpaceTabs tabs={strip} active={active} idPrefix={prefix} onOpen={openTab} onClose={closeTab}
          trailing={<>
            <div className="ib-co-tools-slot" ref={setSlot} />
            {active === THREADS && viewing && places.length > 1 && <MachineGraph places={places} chosen={selectedPlace} phone={phone} onPick={(key) => setFilter(key === filter ? null : key)} />}
            {!compact && onWide && (
              <button type="button" className="ib-co-wide" aria-label={wide ? 'Exit full screen' : 'Full screen'} aria-pressed={wide} title={wide ? 'Exit full screen' : 'Full screen'} onClick={onWide} data-co-wide-toggle="">
                <Pierre icon={wide ? ArrowsContract12 : Arrows12} />
              </button>
            )}
          </>} />
      </nav>
      <div className="ib-co-panel" hidden={!!id || chatOpen} {...spaceTabPanelProps(prefix, THREADS)}>
        <PanelSteps.Provider value={panelSteps}>
          <CoordinatorList selectedPlace={selectedPlace} coordinator={coordinator} lines={lines} onJumpToAsk={onJumpToAsk} onOpen={(key) => show({ id: key })}
            history={(line) => <WorkerHistory line={line} open={show} decide={host?.decideQuestion} visible={viewing && !id} />} />
        </PanelSteps.Provider>
      </div>
      {tabs.map((key) => {
        const line = lines.byId.get(key);
        const selected = key === id;
        return (
          <div key={key} className="ib-co-panel ib-co-worker" hidden={!selected} data-co-file={selected && fileOf ? '' : undefined} {...spaceTabPanelProps(prefix, selected && fileOf ? `${FILE}${key}` : key)}>
            {host && line ? (
              <RegionBoundary name="Worker thread" resetKey={key} onClose={() => close(key)} closeLabel="Back to Threads">
                <WorkerHeader.Provider value={{ layout, slot: active === key && viewing ? slot : null, agent: agentOf(key, true) }}>
                  <CoordinatorWorker host={host} line={line} phone={phone} target={selected ? target : null}
                    visible={viewing && selected} active={viewing && selected && workerFocus} onFocus={() => onWorkerFocus(true)}
                    close={() => close(key)} file={selected ? (fileOf ?? null) : null}
                    openFile={(file, name) => (file ? show({ id: key, file, fileName: name }) : closeFile(key))} />
                </WorkerHeader.Provider>
              </RegionBoundary>
            ) : <button className="ib-co-btn" type="button" onClick={() => openOutside(key)}>Open in Inbox</button>}
          </div>
        );
      })}
    </div>
  );
}
