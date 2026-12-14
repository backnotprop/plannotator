import { useLayoutEffect, useRef, useState } from 'react';
import { RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import { titleOf } from '../components/rowParts';
import { Icon } from '../icons';
import { CoordinatorList } from './CoordinatorList';
import { coordinatorFaceOf } from './CoordinatorPeek';
import { CoordinatorWorker, WorkerHistory } from './CoordinatorWorker';
import { heldEntries, type CoordinatorLines } from './useCoordinatorLines';
import type { ChatFileTabs, WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorFileTab } from './coordinatorFiles';
import { COORDINATOR_SPLIT } from './coordinatorRoom';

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
  /** The chat's file tab (CoordinatorScreen.tsx). Absent: none. */
  chatFile?: ChatFileTabs;
  /** The tabs in full screen, over the chat; and its button at the strip's end. Absent: no button. */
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
 * The width that matters is what's left beside the sidebar, even when the dock itself is hidden.
 * A file is a tab too: the chat's (its viewer, a sibling of the chat, drawn over the panels) and one per worker (that
 * worker's viewer, in its panel). Its tab closes with the file; another tab in front keeps it. */
export function CoordinatorTabs({ coordinator, thread, lines, host, target, show, compact, visible, obscured, phone,
  onCompact, onBack, onJumpToAsk, workerFocus, onWorkerFocus, openOutside, chatFile, wide = false, onWide }: DockProps) {
  const dock = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [workerFiles, setWorkerFiles] = useState<ReadonlyMap<string, CoordinatorFileTab>>(new Map());
  const chatOpen = !!chatFile?.open;
  // The chat's file in front hides the tab under it; that tab is still the target, back in front once the file closes.
  const id = chatOpen ? undefined : target?.id;
  const fileOf = chatOpen ? undefined : target?.file;
  if (target?.id && target.file && workerFiles.get(target.id)?.file !== target.file) {
    setWorkerFiles(new Map(workerFiles).set(target.id, { file: target.file, name: target.fileName ?? 'File' }));
  }
  const viewing = visible && !obscured;
  useLayoutEffect(() => {
    const parent = dock.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const measure = () => { if (parent.clientWidth) onCompact(parent.clientWidth < COORDINATOR_SPLIT); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [onCompact]);

  // The chat's viewer is drawn over the panels, under the tab strip: their box in the window's main area, for coordinator.css.
  useLayoutEffect(() => {
    const strip = nav.current;
    const box = dock.current;
    const main = box?.parentElement;
    if (!strip || !box || !main || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      main.style.setProperty('--co-file-top', `${box.offsetTop + strip.offsetHeight}px`);
      main.style.setProperty('--co-file-left', `${box.offsetLeft}px`);
      main.style.setProperty('--co-file-w', `${box.offsetWidth}px`);
      main.style.setProperty('--co-file-h', `${Math.max(0, box.offsetHeight - strip.offsetHeight)}px`);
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
  }, []);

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
    const tab = dock.current?.querySelector<HTMLButtonElement>('.ib-co-tabs button[aria-pressed="true"]');
    tab?.closest('.ib-co-tab')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (id || compact || chatOpen) tab?.focus({ preventScroll: true });
  }, [id, fileOf, chatOpen, viewing, compact, tabs.length]);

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
      (row || root?.querySelector<HTMLButtonElement>('.ib-co-tabs button[aria-pressed="true"]'))?.focus();
    });
  };

  /** A worker's file tab closed (its tab's ×, or its viewer's): its thread's tab comes to the front. */
  const closeFile = (owner: string) => {
    const next = new Map(workerFiles);
    next.delete(owner);
    setWorkerFiles(next);
    if (id === owner) show({ id: owner });
  };
  const chatTab = chatFile?.tab ?? null;

  return (
    <div ref={dock} className="ib-co-dock" hidden={!visible} data-worker-active={viewing && (compact || workerFocus || chatOpen) || undefined} data-compact={compact || undefined}
      data-co-file={chatOpen ? 'chat' : fileOf ? 'worker' : undefined} data-co-wide={wide || undefined}>
      <nav ref={nav} className="ib-co-tabs" aria-label="Coordinator threads">
        {compact && <button type="button" className="ib-co-btn" onClick={onBack}>‹ Chat</button>}
        <button type="button" className="ib-co-tab" aria-pressed={!id && !chatOpen} onClick={() => show(null)}>
          Threads <span className="ib-co-n">{lines.lines.length}</span>
        </button>
        <div className="ib-co-tabstrip">
          {tabs.map((key) => {
            const line = lines.byId.get(key);
            const name = line ? titleOf(line.row) : 'Thread';
            const file = workerFiles.get(key);
            return (
              <div key={key} style={{ display: 'contents' }}>
                <div className="ib-co-tab">
                  <button type="button" data-worker-tab={key} aria-pressed={id === key && !fileOf} onClick={() => show({ id: key })} title={name}>{name}</button>
                  <button type="button" aria-label={`Close ${name}`} onClick={() => close(key)}><Icon name="x" size={13} /></button>
                </div>
                {file && (
                  <div className="ib-co-tab ib-co-filetab">
                    <button type="button" data-file-tab={key} aria-pressed={id === key && !!fileOf} onClick={() => show({ id: key, file: file.file, fileName: file.name })} title={`${file.name}, from ${name}`}>
                      <Icon name="doc" size={13} />{file.name}
                    </button>
                    <button type="button" aria-label={`Close ${file.name}`} onClick={() => closeFile(key)}><Icon name="x" size={13} /></button>
                  </div>
                )}
              </div>
            );
          })}
          {chatTab && (
            <div className="ib-co-tab ib-co-filetab">
              <button type="button" data-file-tab="chat" aria-pressed={chatOpen} onClick={() => chatFile?.show()} title={chatTab.name}>
                <Icon name="doc" size={13} />{chatTab.name}
              </button>
              <button type="button" aria-label={`Close ${chatTab.name}`} onClick={() => chatFile?.remove()}><Icon name="x" size={13} /></button>
            </div>
          )}
        </div>
        {!compact && onWide && (
          <button type="button" className="ib-co-wide" aria-label={wide ? 'Exit full screen' : 'Full screen'} aria-pressed={wide} title={wide ? 'Exit full screen' : 'Full screen'} onClick={onWide} data-co-wide-toggle="">
            <Icon name={wide ? 'collapse' : 'expand'} size={15} />
          </button>
        )}
      </nav>
      <div className="ib-co-panel" hidden={!!id || chatOpen}>
        <CoordinatorList coordinator={coordinator} lines={lines} onJumpToAsk={onJumpToAsk} face={coordinatorFaceOf(thread)} onOpen={(key) => show({ id: key })}
          history={(line) => <WorkerHistory line={line} open={show} visible={viewing && !id} />} />
      </div>
      {tabs.map((key) => {
        const line = lines.byId.get(key);
        const selected = key === id;
        return (
          <div key={key} className="ib-co-panel ib-co-worker" hidden={!selected} data-co-file={selected && fileOf ? '' : undefined}>
            {host && line ? (
              <RegionBoundary name="Worker thread" resetKey={key} onClose={() => close(key)} closeLabel="Back to Threads">
                <CoordinatorWorker host={host} line={line} phone={phone} target={selected ? target : null}
                  visible={viewing && selected} active={viewing && selected && workerFocus} onFocus={() => onWorkerFocus(true)}
                  close={() => close(key)} file={selected ? (fileOf ?? null) : null}
                  openFile={(file, name) => (file ? show({ id: key, file, fileName: name }) : closeFile(key))} />
              </RegionBoundary>
            ) : <button className="ib-co-btn" type="button" onClick={() => openOutside(key)}>Open in Inbox</button>}
          </div>
        );
      })}
    </div>
  );
}
