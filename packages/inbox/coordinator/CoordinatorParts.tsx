/**
 * The `coordinator` switch's chunk (docs/agent-guides/inbox-coordinator.md): loaded only while the switch is on and
 * something coordinator-shaped draws (coordinatorLazy.tsx), never in the window's main bundle. Its stylesheet comes
 * with it, put in the page when the chunk arrives (as the canvas's does).
 *
 * - `CoordinatorNotice`: restart notices, flags and related workers attached to chat messages.
 * - `CoordinatorHead`: persistent identity, Recap and the narrow layout's Threads button.
 * - `CoordinatorSide`: worker tabs and the list, or the coordinator setup page.
 * - `CoordinatorNavEntries`: the sidebar's entries, one per coordinator chat (a group of them for two or more).
 */
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorTabs, type TabsProps } from './CoordinatorTabs';
import { Modal } from '../components/Updates';
import { SidebarTrigger } from '../shell/sidebar';
import { CoordinatorUnder } from './CoordinatorChat';
import { CoordinatorFace, CoordinatorTitle, CoordinatorPresence as RecapBody, coordinatorName, useChatAgent } from './CoordinatorPresence';
import { chatAgentHost } from './CoordinatorStillFace';
import { CoordinatorPage } from './CoordinatorPage';
import { CoordinatorNotRunning } from './CoordinatorNotRunning';
import { CoordinatorSwitching } from './CoordinatorAgent';
import { formerAgents } from '../thread/switchNotes';
import { COORDINATOR_NOT_RUNNING_NAV } from './notRunningWords';
import { Tip } from '../components/Tip';
import { NEW_COORDINATOR, openNewCoordinator } from './coordinatorCompose';
import { CoordinatorNavMore } from './CoordinatorNavMore';
import type { CoordinatorToast } from './PresenceLines';
import { closeCoordinatorPage, useCoordinatorPageOpen } from './coordinatorPageOpen';
import { RecapContext } from './CoordinatorScreen';
import { useCoordinatorLines } from './useCoordinatorLines';
import css from './coordinator.css?inline';

if (typeof document !== 'undefined' && !document.getElementById('ib-co-styles')) {
  const style = document.createElement('style');
  style.id = 'ib-co-styles';
  style.textContent = css;
  document.head.appendChild(style);
}

export interface CoordinatorPartProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  phone: boolean;
  /** Selects a worker in the right-hand tabs. */
  open: (thread: string) => void;
  /** The names its chat's messages are drawn with: the coordinator's name for its agent's sessions. */
  onSpeakers?: (names: ReadonlyMap<string, string> | null) => void;
  /** Its agent's sessions: their status mark is on its top face, not on their messages' marks (statusOnTop.ts). */
  onStatusOnTop?: (sessions: ReadonlySet<string> | null) => void;
  /** The Inbox's toast (the pane's own): a clear the server refused says why. */
  onToast?: CoordinatorToast;
}

interface HeaderProps extends Pick<CoordinatorPartProps, 'thread' | 'coordinator' | 'onToast'> {
  phone?: boolean;
  sidebar?: boolean;
  compact?: boolean;
  showList?: () => void;
}

/** The recap is an explicit read. Opening the chat leaves its unread or linked message in place. */
export function CoordinatorHead({ coordinator, thread, phone, sidebar, compact, showList }: HeaderProps) {
  const recap = useContext(RecapContext);
  const lines = useCoordinatorLines(coordinator);
  const pending = lines.groups.find((g) => g.group === 'needs_you')?.lines.length ?? 0;
  return (
    <>
      {sidebar && <SidebarTrigger className="ib-co-navtoggle" />}
      <CoordinatorTitle coordinator={coordinator} thread={thread} onRecap={phone ? () => recap?.setOpen(true) : undefined} />
      {!phone && (
        <button type="button" className="ib-co-btn ib-co-recap" aria-label="Recap" aria-haspopup="dialog" title="Recap" onClick={() => recap?.setOpen(true)}>
          <Icon name="clock" size={15} /><span>Recap</span>
        </button>
      )}
      {compact && (
        <button type="button" className="ib-co-btn ib-co-show" onClick={showList} data-co-phone-toggle="">
          Threads{pending > 0 && <span className="ib-co-needed">{pending}<span className="ib-sr"> need you</span></span>}
        </button>
      )}
    </>
  );
}

function CoordinatorPresence(props: React.ComponentProps<typeof RecapBody>) {
  const recap = useContext(RecapContext);
  if (!recap?.open) return null;
  const close = () => recap.setOpen(false);
  return (
    <Modal label="Recap" testId="coordinator-recap" onClose={close} ownKeys className="ib-co-summary">
      <div className="ib-co-summary-top"><strong>Recap</strong><button type="button" className="ib-co-btn" aria-label="Close recap" onClick={close}><Icon name="x" size={16} /></button></div>
      <RecapBody {...props} onOpen={(id) => { close(); props.onOpen(id); }} />
    </Modal>
  );
}

/**
 * The coordinator's own messages carry its name: its agent's sessions (the one it runs as now and those before) map to
 * it, and so do those of the agents that ran it before a switch. Those sessions, named or not, are also the ones whose status mark is on its top face (statusOnTop.ts). Set before
 * the first paint, so the mark is never drawn on both.
 */
function useSpeakers(coordinator: InboxCoordinator, thread: InboxThread, onSpeakers: CoordinatorPartProps['onSpeakers'], onStatusOnTop: CoordinatorPartProps['onStatusOnTop']) {
  const agent = useChatAgent(coordinator.thread_id);
  const name = coordinatorName(coordinator, thread);
  const former = [...formerAgents(thread.messages)];
  const sessions = agent || former.length > 0 ? [...(agent ? [agent.session, ...(agent.continues ?? [])] : []), ...former].join('\n') : '';
  useLayoutEffect(() => {
    onSpeakers?.(name && sessions ? new Map(sessions.split('\n').map((s) => [s, name])) : null);
  }, [name, sessions, onSpeakers]);
  useLayoutEffect(() => {
    onStatusOnTop?.(sessions ? new Set(sessions.split('\n')) : null);
  }, [sessions, onStatusOnTop]);
  useLayoutEffect(() => () => onSpeakers?.(null), [onSpeakers]);
  useLayoutEffect(() => () => onStatusOnTop?.(null), [onStatusOnTop]);
}

export function CoordinatorNotice({ coordinator, thread, phone, open, onSpeakers, onStatusOnTop, onToast }: CoordinatorPartProps) {
  const lines = useCoordinatorLines(coordinator);
  useSpeakers(coordinator, thread, onSpeakers, onStatusOnTop);

  const messageIds = useMemo(() => new Set(thread.messages.map((m) => m.id)), [thread.messages]);
  return (
    <>
      <CoordinatorNotRunning coordinator={coordinator} />
      <CoordinatorSwitching coordinator={coordinator} host={chatAgentHost(coordinator, thread.messages[0])} />
      <CoordinatorPresence coordinator={coordinator} thread={thread} lines={lines} onOpen={open} phone={phone} onToast={onToast} />
      <CoordinatorUnder coordinator={coordinator} lines={lines} messageIds={messageIds} onOpen={open} />
    </>
  );
}

export function CoordinatorSide({ coordinator, thread, phone, open, ...tabs }: CoordinatorPartProps & TabsProps) {
  const lines = useCoordinatorLines(coordinator);
  const chat = thread.thread_id;
  const pageOpen = useCoordinatorPageOpen(chat);
  // The list's steps and looks come with Grid's fields: asked for while this screen shows.
  useEffect(() => {
    gridAskedByCoordinator(true);
    return () => gridAskedByCoordinator(false);
  }, []);
  // This pane moved to another thread (or the chat is a coordinator's no more): its page closes. Another pane's thread leaves it.
  useEffect(() => () => closeCoordinatorPage(chat), [chat]);
  const root = thread.messages[0];
  const agent = chatAgentHost(coordinator, root);
  const name = coordinatorName(coordinator, thread);
  if (pageOpen) return <CoordinatorPage coordinator={coordinator} name={name} agent={agent} lines={lines} onOpen={(id) => { closeCoordinatorPage(chat); open(id); }} />;
  return <CoordinatorTabs {...tabs} coordinator={coordinator} thread={thread} phone={phone} lines={lines} />;
}

/**
 * Its entry and, beside it, its "…" (CoordinatorNavMore.tsx). `plus`: the one coordinator there is, its entry carrying
 * New coordinator's "+" too, before the "…", as a project row's "+" sits before its ⋯.
 */
function NavEntry({ coordinator, current, wrap, plus = false }: { coordinator: InboxCoordinator; current: string | null; wrap: (fn: () => void) => () => void; plus?: boolean }) {
  const [menu, setMenu] = useState(false);
  const lines = useCoordinatorLines(coordinator);
  const list = useListModel(useQueryClient());
  const sections = list?.sections ?? null;
  const chatRow = useMemo(() => (sections ? gridRows(sections).find((r) => r.thread_id === coordinator.thread_id) : undefined), [sections, coordinator.thread_id]);
  // Its name as its presence says it (`coordinatorName`). None yet (the list not read): no entry, never an empty button.
  const label = coordinatorName(coordinator, chatRow);
  if (!label) return null;
  const waiting = lines.lines.filter((l) => l.place.group === 'needs_you').length;
  const on = current === coordinator.thread_id;
  const go = () => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id });
  const entry = (
    <button type="button" className={`ib-nav ib-co-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} onClick={wrap(go)} data-coordinator-nav={coordinator.id}>
      <CoordinatorFace chat={coordinator.thread_id} host={null} name={label} size={20} />
      <span className="ib-co-navname" dir="auto">
        {label}
      </span>
      {/* Its own session not running while something needs it (coordinator-wake.ts): the warning icon before its count,
          its words the Tip (above it, as the sidebar's other Tips, so it covers neither the name nor the count) and the
          accessible name, so the name is not cut further and the count stays. */}
      {coordinator.not_running && (
        <Tip content={COORDINATOR_NOT_RUNNING_NAV}>
          <span className="ib-co-navdown" role="img" aria-label={COORDINATOR_NOT_RUNNING_NAV} data-co-nav-not-running={coordinator.not_running.why}>
            <Icon name="warn" size={13} />
          </span>
        </Tip>
      )}
      {waiting > 0 && <span className="ib-n ib-co-navn">{formatCount(waiting)}</span>}
    </button>
  );
  return (
    <div className="ib-co-plusrow ib-co-navrow" data-plus={plus ? '' : undefined} data-menu={menu ? '' : undefined}>
      {entry}
      {plus && <NewCoordinatorPlusButton wrap={wrap} place="entry" />}
      <CoordinatorNavMore coordinator={coordinator} name={label} open={menu} onOpenChange={setMenu} />
    </div>
  );
}

/**
 * One coordinator: its entry under Inbox, as a destination of its own. Two or more (`group`): the "Coordinators" group
 * above Agents, a quiet heading and an entry each; the heading's "+" is New coordinator (coordinatorCompose.tsx). One:
 * the same "+" on its entry. None yet: New coordinator under Inbox (CoordinatorNav.tsx).
 */
export function CoordinatorNavEntries({ live, current, wrap, group = false }: { live: readonly InboxCoordinator[]; current: string | null; wrap: (fn: () => void) => () => void; group?: boolean }) {
  const headingId = useId();
  const entries = live.map((c) => <NavEntry key={c.id} coordinator={c} current={current} wrap={wrap} />);
  if (!group) return live.length === 1 ? <NavEntry coordinator={live[0]!} current={current} wrap={wrap} plus /> : <>{entries}</>;
  return (
    <section className="ib-co-group" aria-labelledby={headingId} data-coordinator-group="">
      <NewCoordinatorPlus wrap={wrap} place="group">
        <h3 className="ib-side-sec ib-co-sec" id={headingId}>
          <Icon name="layers" />
          <span className="ib-side-sec-l">Coordinators</span>
        </h3>
      </NewCoordinatorPlus>
      {entries}
    </section>
  );
}

/**
 * New coordinator's "+" at the end of the row it wraps (the "Coordinators" heading), as a project row's "+": shown
 * while the row is pointed at or focused, always on a screen that cannot hover. The row itself is drawn as it is
 * without it. The one coordinator's entry draws the same "+" before its "…" (NavEntry).
 */
function NewCoordinatorPlus({ wrap, place, children }: { wrap: (fn: () => void) => () => void; place: 'group' | 'entry'; children: ReactNode }) {
  return (
    <div className="ib-co-plusrow">
      {children}
      <NewCoordinatorPlusButton wrap={wrap} place={place} />
    </div>
  );
}

function NewCoordinatorPlusButton({ wrap, place }: { wrap: (fn: () => void) => () => void; place: 'group' | 'entry' }) {
  return (
    <Tip content={NEW_COORDINATOR}>
      <button type="button" className="ib-pplus ib-co-plus" aria-label={NEW_COORDINATOR} aria-haspopup="dialog" data-coordinator-new={place} onClick={wrap(openNewCoordinator)}>
        <Icon name="plus" size={16} />
      </button>
    </Tip>
  );
}
