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
import type { WorkerTarget } from './CoordinatorScreen';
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
}

interface DockProps extends TabsProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  lines: CoordinatorLines;
  phone: boolean;
}

/** The list stays mounted under worker tabs, including its open disclosure and scroll position.
 * The width that matters is what's left beside the sidebar, even when the dock itself is hidden. */
export function CoordinatorTabs({ coordinator, thread, lines, host, target, show, compact, visible, obscured, phone,
  onCompact, onBack, onJumpToAsk, workerFocus, onWorkerFocus, openOutside }: DockProps) {
  const dock = useRef<HTMLDivElement>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const id = target?.id;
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

  useLayoutEffect(() => {
    const held = new Set(heldEntries(coordinator).map((e) => e.thread_id));
    if (id && !held.has(id)) show(null);
    if ((id && held.has(id) && !tabs.includes(id)) || tabs.some((t) => !held.has(t))) {
      const next = tabs.filter((t) => held.has(t));
      if (id && held.has(id) && !next.includes(id)) next.push(id);
      setTabs(next);
    }
  }, [coordinator, id, tabs, show]);

  useLayoutEffect(() => {
    if (!viewing) return;
    const tab = dock.current?.querySelector<HTMLButtonElement>('.ib-co-tabs button[aria-pressed="true"]');
    tab?.closest('.ib-co-tab')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (id || compact) tab?.focus({ preventScroll: true });
  }, [id, viewing, compact, tabs.length]);

  const close = (key: string) => {
    setTabs(tabs.filter((t) => t !== key));
    if (id === key) show(null);
    requestAnimationFrame(() => {
      const root = dock.current;
      const row = id === key && root?.querySelector<HTMLButtonElement>(`[data-co-row="${CSS.escape(key)}"]`);
      (row || root?.querySelector<HTMLButtonElement>('.ib-co-tabs button[aria-pressed="true"]'))?.focus();
    });
  };

  return (
    <div ref={dock} className="ib-co-dock" hidden={!visible} data-worker-active={viewing && (compact || workerFocus) || undefined} data-compact={compact || undefined}>
      <nav className="ib-co-tabs" aria-label="Coordinator threads">
        {compact && <button type="button" className="ib-co-btn" onClick={onBack}>‹ Chat</button>}
        <button type="button" className="ib-co-tab" aria-pressed={!id} onClick={() => show(null)}>
          Threads <span className="ib-co-n">{lines.lines.length}</span>
        </button>
        <div className="ib-co-tabstrip">
          {tabs.map((key) => {
            const line = lines.byId.get(key);
            const name = line ? titleOf(line.row) : 'Thread';
            return (
              <div key={key} className="ib-co-tab">
                <button type="button" data-worker-tab={key} aria-pressed={id === key} onClick={() => show({ id: key })} title={name}>{name}</button>
                <button type="button" aria-label={`Close ${name}`} onClick={() => close(key)}><Icon name="x" size={13} /></button>
              </div>
            );
          })}
        </div>
      </nav>
      <div className="ib-co-panel" hidden={!!id}>
        <CoordinatorList coordinator={coordinator} lines={lines} onJumpToAsk={onJumpToAsk} face={coordinatorFaceOf(thread)} onOpen={(key) => show({ id: key })}
          history={(line) => <WorkerHistory line={line} open={show} decide={host?.decideQuestion} visible={viewing && !id} />} />
      </div>
      {tabs.map((key) => {
        const line = lines.byId.get(key);
        const selected = key === id;
        return (
          <div key={key} className="ib-co-panel ib-co-worker" hidden={!selected}>
            {host && line ? (
              <RegionBoundary name="Worker thread" resetKey={key} onClose={() => close(key)} closeLabel="Back to Threads">
                <CoordinatorWorker host={host} line={line} phone={phone} target={selected ? target : null}
                  visible={viewing && selected} active={viewing && selected && workerFocus} onFocus={() => onWorkerFocus(true)}
                  close={() => close(key)} />
              </RegionBoundary>
            ) : <button className="ib-co-btn" type="button" onClick={() => openOutside(key)}>Open in Inbox</button>}
          </div>
        );
      })}
    </div>
  );
}
