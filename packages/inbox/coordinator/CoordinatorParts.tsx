/**
 * The `coordinator` switch's chunk (docs/agent-guides/inbox-coordinator.md): loaded only while the switch is on and
 * something coordinator-shaped draws (coordinatorLazy.tsx), never in the window's main bundle. Its stylesheet comes
 * with it, put in the page when the chunk arrives (as the canvas's does).
 *
 * - `CoordinatorNotice`: restart notices, passed-up items and related workers attached to chat messages.
 * - `CoordinatorPassedUp`: the passed-up items in the chat's "Only the questions".
 * - `CoordinatorHead`: persistent identity, Recap and the narrow layout's Threads button, both icons there.
 * - `CoordinatorSide`: worker tabs and the list, or the coordinator setup page.
 * - `CoordinatorNavEntries`: the sidebar's entries, one per coordinator chat.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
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
import { PassedUpView } from './PassedUp';
import type { PassedUpItem } from './passedUpItems';
import { CoordinatorFace, CoordinatorTitle, CoordinatorPresence as RecapBody, coordinatorName, useChatAgent } from './CoordinatorPresence';
import { chatAgentHost } from './CoordinatorStillFace';
import { CoordinatorPage } from './CoordinatorPage';
import { CoordinatorNotRunning } from './CoordinatorNotRunning';
import { CoordinatorSwitching } from './CoordinatorAgent';
import { formerAgents } from '../thread/switchNotes';
import { COORDINATOR_NOT_RUNNING_NAV } from './notRunningWords';
import { Tip } from '../components/Tip';
import { CoordinatorNavMore } from './CoordinatorNavMore';
import { useHoldPress } from '../holdPress';
import { closeTotPickerOn, openTotPicker } from './totPick';
import type { CoordinatorToast } from './PresenceLines';
import { closeCoordinatorPage, useCoordinatorPageOpen } from './coordinatorPageOpen';
import { RecapContext } from './CoordinatorScreen';
import { useCoordinatorLines } from './useCoordinatorLines';
export { TotMark } from './TotMark';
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
/** Its face at the chat's foot while it works; the header's gives way meanwhile (coordinator.css). */
export function CoordinatorRunFace({ coordinator, thread }: { coordinator: InboxCoordinator; thread: InboxThread }) {
  return <CoordinatorFace chat={coordinator.thread_id} host={chatAgentHost(coordinator, thread.messages[0])} name={coordinatorName(coordinator, thread)} size={20} moving />;
}

export function CoordinatorHead({ coordinator, thread, phone, sidebar, compact, showList }: HeaderProps) {
  const recap = useContext(RecapContext);
  const lines = useCoordinatorLines(coordinator);
  const pending = lines.groups.find((g) => g.group === 'needs_you')?.lines.length ?? 0;
  return (
    <>
      {sidebar && <SidebarTrigger className="ib-co-navtoggle" />}
      <CoordinatorTitle coordinator={coordinator} thread={thread} />
      {/* A phone or a narrow window: one row of icon buttons, the size of the bar's others (the person, 2026-12-14). */}
      {phone || compact ? (
        <Tip content="Recap">
          <button type="button" className="ib-iconbtn ib-co-recap" aria-label="Recap" aria-haspopup="dialog" onClick={() => recap?.setOpen(true)}>
            <Icon name="clock" size={17} />
          </button>
        </Tip>
      ) : (
        <button type="button" className="ib-co-btn ib-co-recap" aria-label="Recap" aria-haspopup="dialog" title="Recap" onClick={() => recap?.setOpen(true)}>
          <Icon name="clock" size={15} /><span>Recap</span>
        </button>
      )}
      {compact && (
        <Tip content="Threads">
          <button type="button" className="ib-iconbtn ib-artbtn ib-co-show" aria-label={pending > 0 ? `Threads, ${pending} need${pending === 1 ? 's' : ''} you` : 'Threads'} onClick={showList} data-co-phone-toggle="">
            <Icon name="contents" size={17} />
            {pending > 0 && <span className="ib-artbtn-n ib-co-needed" aria-hidden="true">{pending}</span>}
          </button>
        </Tip>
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
 * it, and so do those of the agents that ran it before a switch. Its record names its agent's session (`chat_agent`),
 * so they keep the name while that agent is not running, when the agents' list has no row for it. The listed sessions, named or not, are also the ones whose status mark is on its top face (statusOnTop.ts). Set before
 * the first paint, so the mark is never drawn on both.
 */
function useSpeakers(coordinator: InboxCoordinator, thread: InboxThread, onSpeakers: CoordinatorPartProps['onSpeakers'], onStatusOnTop: CoordinatorPartProps['onStatusOnTop']) {
  const agent = useChatAgent(coordinator.thread_id);
  const name = coordinatorName(coordinator, thread);
  const former = [...formerAgents(thread.messages)];
  const sessions = agent || former.length > 0 ? [...(agent ? [agent.session, ...(agent.continues ?? [])] : []), ...former].join('\n') : '';
  const speaking = [coordinator.chat_agent?.session, sessions].filter(Boolean).join('\n');
  useLayoutEffect(() => {
    onSpeakers?.(name && speaking ? new Map(speaking.split('\n').map((s) => [s, name])) : null);
  }, [name, speaking, onSpeakers]);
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

export function CoordinatorPassedUp({ coordinator, items, open }: { coordinator: InboxCoordinator; items: readonly PassedUpItem[]; open: (thread: string) => void }) {
  const lines = useCoordinatorLines(coordinator);
  return (
    <>
      {items.map((item) => (
        <article key={`${item.thread_id}:${item.id}`} className="ib-qo-group" data-qo-passed-up={item.id}>
          <PassedUpView item={item} line={lines.byId.get(item.thread_id) ?? null} onOpen={open} />
        </article>
      ))}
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

function NavEntry({ coordinator, current, wrap }: { coordinator: InboxCoordinator; current: string | null; wrap: (fn: () => void) => () => void }) {
  const [menu, setMenu] = useState(false);
  // A finger held on the entry opens the Tot picker on its face (the agents' face picker's long press); focus comes back to its "…".
  const hold = useHoldPress(true, () => openTotPicker(coordinator.thread_id, 'nav', document.querySelector<HTMLElement>(`[data-coordinator-more="${CSS.escape(coordinator.id)}"]`), true));
  const lines = useCoordinatorLines(coordinator);
  const list = useListModel(useQueryClient());
  const sections = list?.sections ?? null;
  const chatRow = useMemo(() => (sections ? gridRows(sections).find((r) => r.thread_id === coordinator.thread_id) : undefined), [sections, coordinator.thread_id]);
  // Its name as its presence says it (`coordinatorName`). None yet (the list not read): no entry, never an empty button.
  const label = coordinatorName(coordinator, chatRow);
  if (!label) return null;
  // Its own chat's open question counts too, as a thread's does in the list.
  const waiting = lines.lines.filter((l) => l.place.group === 'needs_you').length + (chatRow?.waiting_since ? 1 : 0);
  const on = current === coordinator.thread_id;
  const go = () => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id });
  const entry = (
    <button type="button" className={`ib-nav ib-co-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} data-coordinator-nav={coordinator.id} data-tot-hold="" {...hold.props}
      onClick={(e) => {
        // The click that ends a hold is the hold's: the picker stays open and the chat does not open under it.
        if (hold.swallowClick() || closeTotPickerOn(coordinator.thread_id)) e.preventDefault();
        else wrap(go)();
      }}>
      <CoordinatorFace chat={coordinator.thread_id} host={null} name={label} size={20} place="nav" />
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
    <div className="ib-co-navrow" data-menu={menu ? '' : undefined}>
      {entry}
      <CoordinatorNavMore coordinator={coordinator} name={label} open={menu} onOpenChange={setMenu} />
    </div>
  );
}

export function CoordinatorNavEntries({ live, current, wrap }: { live: readonly InboxCoordinator[]; current: string | null; wrap: (fn: () => void) => () => void }) {
  return <>{live.map((c) => <NavEntry key={c.id} coordinator={c} current={current} wrap={wrap} />)}</>;
}
