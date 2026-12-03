/**
 * The `coordinator` switch's chunk (docs/agent-guides/inbox-coordinator.md): loaded only while the switch is on and
 * something coordinator-shaped draws (coordinatorLazy.tsx), never in the window's main bundle. Its stylesheet comes
 * with it, put in the page when the chunk arrives (as the canvas's does).
 *
 * - `CoordinatorNotice`: above a coordinator chat's messages (the summary; on a phone, the "Threads" toggle and its
 *   list) and its threads under the messages they came from.
 * - `CoordinatorSide`: beside the chat, its list; or, while open, its page in the chat's place.
 * - `CoordinatorNavEntries`: the sidebar's entries, one per coordinator chat.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { titleOf } from '../components/rowParts';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorList } from './CoordinatorList';
import { CoordinatorSince, CoordinatorUnder } from './CoordinatorChat';
import { CoordinatorPage } from './CoordinatorPage';
import { coordinatorFaceOf } from './CoordinatorPeek';
import { closeCoordinatorPage, useCoordinatorPageOpen } from './coordinatorPageOpen';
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
  /** Opens a thread in the Inbox. */
  open: (thread: string) => void;
}

/** Once per chat opened: the pane shows its top, where "Since you were last here" is, after the thread's own landing. */
function useSummaryFirst(threadId: string, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => {
      const body = document.querySelector(`section.ib-pane[data-thread-id="${CSS.escape(threadId)}"] [data-coordinator-since]`);
      body?.scrollIntoView({ block: 'start' });
    }, 400);
    return () => clearTimeout(timer);
  }, [threadId, on]);
}

export function CoordinatorNotice({ coordinator, thread, phone, open }: CoordinatorPartProps) {
  const lines = useCoordinatorLines(coordinator);
  const [listOpen, setListOpen] = useState(false);
  const messageIds = useMemo(() => new Set(thread.messages.map((m) => m.id)), [thread.messages]);
  return (
    <>
      <CoordinatorSince coordinator={coordinator} lines={lines} onOpen={open} />
      {phone && lines.lines.length > 0 && (
        <div className="ib-co-phone">
          <button type="button" className="ib-co-btn" aria-expanded={listOpen} onClick={() => setListOpen((o) => !o)} data-co-phone-toggle="">
            <Icon name={listOpen ? 'chevU' : 'chevD'} size={14} />
            {`Threads ${lines.lines.length}`}
          </button>
          {listOpen && <CoordinatorList coordinator={coordinator} lines={lines} onOpen={open} face={coordinatorFaceOf(thread)} />}
        </div>
      )}
      <CoordinatorUnder coordinator={coordinator} lines={lines} messageIds={messageIds} onOpen={open} />
    </>
  );
}

export function CoordinatorSide({ coordinator, thread, phone, open }: CoordinatorPartProps) {
  const lines = useCoordinatorLines(coordinator);
  const chat = thread.thread_id;
  const pageOpen = useCoordinatorPageOpen(chat);
  useSummaryFirst(chat, !!coordinator.summary);
  // The list's steps and looks come with Grid's fields: asked for while this screen shows.
  useEffect(() => {
    gridAskedByCoordinator(true);
    return () => gridAskedByCoordinator(false);
  }, []);
  // This pane moved to another thread (or the chat is a coordinator's no more): its page closes. Another pane's thread leaves it.
  useEffect(() => () => closeCoordinatorPage(chat), [chat]);
  const root = thread.messages[0];
  const agent = root?.launch?.agent ?? null;
  const name = coordinator.name ?? thread.thread_name ?? thread.subject ?? '';
  if (pageOpen) return <CoordinatorPage coordinator={coordinator} name={name} agent={agent} lines={lines} onOpen={open} />;
  return phone ? null : <CoordinatorList coordinator={coordinator} lines={lines} onOpen={open} face={coordinatorFaceOf(thread)} />;
}

function NavEntry({ coordinator, current, wrap }: { coordinator: InboxCoordinator; current: string | null; wrap: (fn: () => void) => () => void }) {
  const lines = useCoordinatorLines(coordinator);
  const list = useListModel(useQueryClient());
  const sections = list?.sections ?? null;
  const chatRow = useMemo(() => (sections ? gridRows(sections).find((r) => r.thread_id === coordinator.thread_id) : undefined), [sections, coordinator.thread_id]);
  // No name of its own: the chat's thread name. Neither yet (the list not read): no entry, never an empty button.
  const label = coordinator.name || (chatRow ? titleOf(chatRow) : '');
  if (!label) return null;
  const waiting = lines.lines.filter((l) => l.place.group === 'needs_you').length;
  const on = current === coordinator.thread_id;
  const go = () => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id });
  return (
    <button type="button" className={`ib-nav ib-co-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} onClick={wrap(go)} data-coordinator-nav={coordinator.id}>
      <Icon name="layers" />
      <span className="ib-co-navname" dir="auto">
        {label}
      </span>
      {waiting > 0 && <span className="ib-n ib-co-navn">{formatCount(waiting)}</span>}
    </button>
  );
}

export function CoordinatorNavEntries({ live, current, wrap }: { live: readonly InboxCoordinator[]; current: string | null; wrap: (fn: () => void) => () => void }) {
  return (
    <>
      {live.map((c) => (
        <NavEntry key={c.id} coordinator={c} current={current} wrap={wrap} />
      ))}
    </>
  );
}
