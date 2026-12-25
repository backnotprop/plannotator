/**
 * The `coordinator` switch's chunk (docs/agent-guides/inbox-coordinator.md): loaded only while the switch is on and
 * something coordinator-shaped draws (coordinatorLazy.tsx), never in the window's main bundle. Its stylesheet comes
 * with it, put in the page when the chunk arrives (as the canvas's does).
 *
 * - `CoordinatorNotice`: restart notices, passed-up items and related workers attached to chat messages.
 * - `CoordinatorPassedUp`: the passed-up items in the chat's "Only the questions".
 * - `CoordinatorHead`: persistent identity and the narrow layout's Threads button, an icon there.
 * - `CoordinatorSide`: worker tabs and the list, or the coordinator setup page.
 * - `CoordinatorNavEntries`: the sidebar's entries, one per coordinator chat.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorTabs, type TabsProps } from './CoordinatorTabs';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { CoordinatorUnder } from './CoordinatorChat';
import type { Decide } from './WaitingCard';
import { PassedUpView, byItemMessage } from './PassedUp';
import type { PassedUpItem } from './passedUpItems';
import { CoordinatorFace, CoordinatorTitle, coordinatorName, useChatAgent } from './CoordinatorPresence';
import { chatAgentHost } from './CoordinatorStillFace';
import { WelcomeMessage } from './WelcomeMessage';
import type { FirstGoal } from './CoordinatorWelcome';
import { CoordinatorPage } from './CoordinatorPage';
import { CoordinatorNotRunning } from './CoordinatorNotRunning';
import { CoordinatorSwitching } from './CoordinatorAgent';
import { formerAgents } from '../thread/switchNotes';
import { COORDINATOR_NOT_RUNNING_NAV } from './notRunningWords';
import { Tip } from '../components/Tip';
import { CoordinatorNavContext, CoordinatorNavMore } from './CoordinatorNavMore';
import { usePhone } from '../phone';
import { ProjectNameField } from '../components/ProjectRow';
import { postThreadName, canRenameThread } from '../data/actions/renameThread';
import { INBOX_THREAD_NAME_MAX } from '@plannotator/core/inbox-types';
import { InboxHeldError } from '../api';
import { composerToast } from '../compose/openComposer';
import { errorToast } from '../toastError';
import { readCoordinators } from './coordinatorStore';
import { useHoldPress } from '../holdPress';
import { closeTotPickerOn, openTotPicker } from './totPick';
import type { InboxToastModel } from '../components/Toast';

type CoordinatorToast = (toast: Omit<InboxToastModel, 'id'>) => void;
import { closeCoordinatorPage, useCoordinatorPageOpen } from './coordinatorPageOpen';
import { usePassedUpCount } from './passedUpAnswers';
import { passedUpOf } from './passedUpItems';
import { useCoordinatorLines } from './useCoordinatorLines';
import { shownLines } from './hiddenRows';
export { TotMark } from './TotMark';
import { ReviewSwitch } from './ReviewWindow';
import type { Review } from './useReview';
export { ReviewWindow } from './ReviewWindow';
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
  /** Opens Decide on one question of a worker's thread; absent while Decision mode is off. */
  decide?: Decide;
}

interface HeaderProps extends Pick<CoordinatorPartProps, 'thread' | 'coordinator' | 'onToast'> {
  phone?: boolean;
  sidebar?: boolean;
  compact?: boolean;
  run?: InboxRun | null;
  obscured?: boolean;
  speakers?: ReadonlyMap<string, string> | null;
  review?: Review;
  showList?: () => void;
  /** The panel is closed beside the chat: the header keeps room at its end for the panel's toggle. */
  panel?: boolean;
}

export function CoordinatorHead({ coordinator, thread, sidebar, compact, run, speakers, obscured, showList, review, panel }: HeaderProps) {
  const last = thread.messages.at(-1);
  const answered = last?.author.kind === 'agent' && !last.coordinator_guest && last.author.session && speakers?.has(last.author.session);
  const prompt = run?.state === 'waiting_answer' || (run?.state === 'waiting_terminal' && run.rex?.waiting !== 'auth');
  const turn = run?.state === 'working' || run?.state === 'starting' ? 'working' : !run && answered ? 'done' : undefined;
  const lines = useCoordinatorLines(coordinator);
  const waiting = usePassedUpCount(passedUpOf(coordinator));
  const pending = coordinator.says_now ? waiting : (shownLines(lines.groups.find((g) => g.group === 'needs_you')?.lines ?? [], coordinator.hidden).length);
  return (
    <>
      {sidebar && <PhoneSidebarTrigger className="ib-co-navtoggle" />}
      <CoordinatorTitle coordinator={coordinator} thread={thread} turn={turn} prompt={prompt} obscured={obscured} />
      {review?.enabled && <ReviewSwitch review={review} />}
      {compact && (
        <Tip content={pending > 0 ? `Threads · ${pending} need${pending === 1 ? 's' : ''} you` : 'Threads'}>
          <button type="button" className="ib-iconbtn ib-artbtn ib-co-show" aria-label={pending > 0 ? `Threads, ${pending} need${pending === 1 ? 's' : ''} you` : 'Threads'} onClick={showList} data-co-phone-toggle="">
            <Icon name="contents" size={17} />
            {pending > 0 && <span className="ib-artbtn-n ib-co-needed" aria-hidden="true">{pending}</span>}
          </button>
        </Tip>
      )}
      {panel && <span className="ib-co-panelroom" aria-hidden="true" />}
    </>
  );
}

/**
 * The sessions whose messages carry the coordinator's name: its agent's, the one its record names (`chat_agent`, so they
 * keep it while that agent is not running), those it continues, and the agents that ran it before a switch (these keep
 * their own head: coordinatorSpeaker.ts).
 */
function useSpeakers(coordinator: InboxCoordinator, thread: InboxThread, onSpeakers: CoordinatorPartProps['onSpeakers'], onStatusOnTop: CoordinatorPartProps['onStatusOnTop']) {
  const agent = useChatAgent(coordinator.thread_id);
  const name = coordinatorName(coordinator, thread);
  const sessions = [...new Set([coordinator.chat_agent?.session, agent?.session, ...(agent?.continues ?? []), ...formerAgents(thread.messages)].filter(Boolean))].join('\n');
  useLayoutEffect(() => {
    onSpeakers?.(name && sessions ? new Map(sessions.split('\n').map((s) => [s, name])) : null);
  }, [name, sessions, onSpeakers]);
  useLayoutEffect(() => {
    onStatusOnTop?.(sessions ? new Set(sessions.split('\n')) : null);
  }, [sessions, onStatusOnTop]);
  useLayoutEffect(() => () => onSpeakers?.(null), [onSpeakers]);
  useLayoutEffect(() => () => onStatusOnTop?.(null), [onStatusOnTop]);
}

export function CoordinatorNotice({ coordinator, thread, open, onSpeakers, onStatusOnTop, decide }: CoordinatorPartProps) {
  const lines = useCoordinatorLines(coordinator);
  useSpeakers(coordinator, thread, onSpeakers, onStatusOnTop);

  const messageIds = useMemo(() => new Set(thread.messages.map((m) => m.id)), [thread.messages]);
  return (
    <>
      <CoordinatorNotRunning coordinator={coordinator} />
      <CoordinatorSwitching coordinator={coordinator} host={chatAgentHost(coordinator, thread.messages[0])} />
      <CoordinatorUnder coordinator={coordinator} lines={lines} messageIds={messageIds} onOpen={open} decide={decide} />
    </>
  );
}

/** Its first message, in the feed where the thread became a coordinator's chat. */
export function CoordinatorFirst({ coordinator, thread, goal }: { coordinator: InboxCoordinator; thread: InboxThread; goal: FirstGoal }) {
  return <WelcomeMessage key={coordinator.id} coordinator={coordinator} host={chatAgentHost(coordinator, thread.messages[0])} name={coordinatorName(coordinator, thread)} goal={goal} />;
}

export function CoordinatorPassedUp({ coordinator, items, open }: { coordinator: InboxCoordinator; items: readonly PassedUpItem[]; open: (thread: string) => void }) {
  const lines = useCoordinatorLines(coordinator);
  return (
    <>
      {byItemMessage(items).map(({ item, siblings }) => (
        <article key={`${item.thread_id}:${item.id}`} className="ib-qo-group" data-qo-passed-up={item.id}>
          <PassedUpView item={item} siblings={siblings} line={lines.byId.get(item.thread_id) ?? null} onOpen={open} alone by={coordinatorName(coordinator, null) || 'Coordinator'} />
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

function NavEntry({ coordinator, chatRow, current, wrap }: { chatRow?: InboxListRow; coordinator: InboxCoordinator; current: string | null; wrap: (fn: () => void) => () => void }) {
  const [menu, setMenu] = useState(false);
  const [context, setContext] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const phone = usePhone();
  const more = useRef<HTMLButtonElement>(null);
  const toField = useRef(false);
  const backToMore = useRef(false);
  useEffect(() => {
    if (renaming || !backToMore.current) return;
    backToMore.current = false;
    more.current?.focus();
  }, [renaming]);
  const hold = useHoldPress(true, () => openTotPicker(coordinator.thread_id, 'nav', more.current, true));
  const label = coordinatorName(coordinator, chatRow);
  if (!label) return null;
  const on = current === coordinator.thread_id;
  const go = () => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id });
  const onRename = canRenameThread(coordinator.thread_id)
    ? () => {
        toField.current = true;
        setMenu(false);
        setRenaming(true);
      }
    : undefined;
  const doneRenaming = (refocus: boolean) => {
    toField.current = false;
    backToMore.current = refocus;
    setRenaming(false);
  };
  if (renaming) {
    return (
      <div className="ib-co-navrow" data-renaming="">
        <ProjectNameField
          name={label}
          folder={label}
          others={[]}
          label="Coordinator name"
          max={INBOX_THREAD_NAME_MAX}
          onCancel={doneRenaming}
          onSave={async (next) => {
            try {
              await postThreadName(coordinator.thread_id, next);
            } catch (cause) {
              composerToast(errorToast(cause, 'The name did not change.'), 7000);
              if (!(cause instanceof InboxHeldError)) return false;
            }
            void readCoordinators();
            doneRenaming(true);
            return true;
          }}
        />
      </div>
    );
  }
  const entry = (
    <button type="button" className={`ib-nav ib-co-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} data-coordinator-nav={coordinator.id} data-tot-hold="" {...hold.props}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (hold.swallowClick() || closeTotPickerOn(coordinator.thread_id)) e.preventDefault();
        else wrap(go)();
      }}>
      <CoordinatorFace chat={coordinator.thread_id} host={chatRow?.addressee?.host ?? null} name={label} size={20} place="nav"
        turn={chatRow?.run ? 'working' : chatRow?.last_author === 'agent' ? 'done' : undefined}
        asking={!!chatRow?.questions && chatRow.questions.open > (chatRow.questions.actions ?? 0)} />
      <span className="ib-co-navname" dir="auto">
        {label}
      </span>
      {coordinator.not_running && (
        <Tip content={COORDINATOR_NOT_RUNNING_NAV}>
          <span className="ib-co-navdown" role="img" aria-label={COORDINATOR_NOT_RUNNING_NAV} data-co-nav-not-running={coordinator.not_running.why}>
            <Icon name="warn" size={13} />
          </span>
        </Tip>
      )}
    </button>
  );
  const row = (
    <div className="ib-co-navrow" data-menu={menu || context ? '' : undefined}>
      {entry}
      <CoordinatorNavMore coordinator={coordinator} name={label} open={menu} onOpenChange={setMenu} more={more} onRename={onRename} toField={toField} />
    </div>
  );
  if (phone) return row;
  return <CoordinatorNavContext coordinator={coordinator} name={label} row={row} onOpenChange={setContext} more={more} onRename={onRename} toField={toField} />;
}

export function CoordinatorNavEntries({ live, current, wrap }: { live: readonly InboxCoordinator[]; current: string | null; wrap: (fn: () => void) => () => void }) {
  const sections = useListModel(useQueryClient())?.sections;
  const chats = useMemo(() => sections && new Map(gridRows(sections).map(row => [row.thread_id, row])), [sections]);
  return <>{live.map((c) => <NavEntry key={c.id} coordinator={c} chatRow={chats?.get(c.thread_id)} current={current} wrap={wrap} />)}</>;
}
