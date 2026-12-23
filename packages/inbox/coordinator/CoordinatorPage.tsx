/**
 * A coordinator's own page, "Instructions and setup" (docs/agent-guides/inbox-coordinator.md; the owner's yes on the
 * drawn page, 2026-12-03): the person's own instructions (kept in the Inbox, edited in place), how it runs (the agent
 * that runs it, CoordinatorAgent.tsx; the one it starts threads with, what it looks after), its recent
 * activity, and Stop coordinator. Reached from the chat's "…" menu; it takes the chat's place until Back to
 * chat. On a phone its header is every phone screen's: Back first, named by the chat, then the title. Reminders are not
 * drawn yet: nothing sets one.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxCoordinator, InboxCoordinatorActivity, InboxCoordinatorSettings } from '../../shared/inbox/coordinator-types';
import { COORDINATOR_CAPS, COORDINATOR_DEFAULT_SETTINGS, coordinatorStartAgents } from '../../shared/inbox/coordinator-fields';
import { HostMark, Icon } from '../icons';
import { usePhone } from '../phone';
import { shortTime } from '../format';
import { hostName } from '../components/NewMessage';
import { titleOf } from '../components/rowParts';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { coordinatorWrites } from './coordinatorStore';
import { CoordinatorAgentRow } from './CoordinatorAgent';
import { CoordinatorPick } from './CoordinatorPick';
import { CoordinatorRules } from './CoordinatorRules';
import { CloudChoices, FullPermissions, WorkerPicker } from './CoordinatorWelcome';
import { useCoordinatorComputers } from './coordinatorComputers';
import { welcomeOf, type WelcomeValue } from './welcomeValue';
import { CoordinatorProjects } from './CoordinatorProjects';
import { useCoordinatorOffered } from './coordinatorTags';
import { closeCoordinatorPage, focusChatMore } from './coordinatorPageOpen';
import { STOP_COORDINATOR, stopCoordinator } from './stopCoordinator';
import type { CoordinatorLines } from './useCoordinatorLines';

const ACTIVITY_ICON: Record<InboxCoordinatorActivity['kind'], Parameters<typeof Icon>[0]['name']> = {
  started: 'plus',
  adopted: 'plus',
  released: 'minus',
  done: 'check',
  status: 'refresh',
  flagged: 'minus',
  told: 'reply',
  woke: 'bell',
  summary: 'doc',
  note: 'comment',
  stopped: 'stop',
  restarted: 'restart',
  closed: 'stop',
  switched: 'swap',
  passed_up: 'minus',
  answered: 'reply',
  planned: 'check',
};

function Instructions({ coordinator }: { coordinator: InboxCoordinator }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const text = coordinator.instructions?.text ?? '';
  useEffect(() => {
    if (draft !== null) area.current?.focus();
    else if (wasEditing.current) editButton.current?.focus();
    wasEditing.current = draft !== null;
  }, [draft !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => {
    coordinatorWrites
      .instructions(coordinator.id, draft && draft.trim() ? draft : null)
      .then(() => {
        setDraft(null);
        setFailed(null);
      })
      // The Inbox's own neutral words, never the route's sentence (written for agents and logs).
      .catch(() => setFailed('The setting was not saved.'));
  };
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-instr-h" data-co-instructions="">
      <div className="ib-co-sech">
        <h3 id="ib-co-instr-h">Your instructions</h3>
        {draft === null && (
          <button ref={editButton} type="button" className="ib-co-btn" onClick={() => setDraft(text)} data-co-edit="">
            Edit
          </button>
        )}
      </div>
      {draft === null ? (
        text ? <p className="ib-co-instr" dir="auto">{text}</p> : <p className="ib-co-hint">No instructions yet.</p>
      ) : (
        <>
          <textarea ref={area} className="ib-co-area" aria-label="Your instructions" value={draft} maxLength={COORDINATOR_CAPS.instructions} rows={5} onChange={(e) => setDraft(e.target.value)} dir="auto" />
          <div className="ib-co-editbar">
            <button type="button" className="ib-co-btn ib-co-primary" onClick={save} data-co-save="">
              Save
            </button>
            <button type="button" className="ib-co-btn ib-co-quiet" onClick={() => setDraft(null)} data-co-cancel="">
              Cancel
            </button>
            {failed && <span className="ib-co-fail" role="alert">{failed}</span>}
          </div>
        </>
      )}
      <p className="ib-co-hint">Kept in your Inbox, not in your agents' files.</p>
    </section>
  );
}

function Settings({ coordinator, agent, lines }: { coordinator: InboxCoordinator; agent: string | null; lines: CoordinatorLines }) {
  const s: InboxCoordinatorSettings = coordinator.settings ?? COORDINATOR_DEFAULT_SETTINGS;
  const change = (patch: Partial<InboxCoordinatorSettings>) => void coordinatorWrites.settings(coordinator.id, patch).catch(() => {});
  const list = useListModel(useQueryClient());
  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of list?.sections ? gridRows(list.sections) : []) if (row.project) seen.set(row.project.id, row.project.name);
    return seen;
  }, [list?.sections]);
  // The kinds `start` takes: Antigravity only while New message offers it (as the chat's `@` last read it).
  const offered = useCoordinatorOffered();
  const startAgents = coordinatorStartAgents((agent) => offered.includes(agent)).filter((a) =>
    a === 'conductor' ? !s.cloud || s.cloud.providers.includes('conductor') : !s.workers || s.workers.some((w) => w.agent === a));
  const preferred = s.starts_with && startAgents.includes(s.starts_with) ? s.starts_with : '';
  const [error, setError] = useState<string | null>(null);
  const value = welcomeOf(coordinator);
  const computers = useCoordinatorComputers(true, coordinator.machine ?? null);
  const onChange = (next: WelcomeValue) => {
    setError(null);
    void coordinatorWrites.welcome(coordinator.id, value, next, false)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not save these choices.'));
  };
  return (
    <><section className="ib-co-sec" aria-labelledby="ib-co-runs-h">
      <h3 id="ib-co-runs-h">How it runs</h3>
      <CoordinatorAgentRow coordinator={coordinator} host={agent} lines={lines} />
      <div className="ib-co-set">
        <span>Worker agents</span>
        <WorkerPicker setup machine={coordinator.machine} value={value} onChange={onChange} computers={computers} />
      </div>
      <FullPermissions always computers={computers} machine={coordinator.machine ?? null} />
      <div className="ib-co-set">
        <span id="ib-co-agent">Starts new threads with</span>
        <CoordinatorPick
          label="Starts new threads with"
          value={preferred}
          options={[{ value: '', label: s.workers ? 'Automatic' : "The chat's agent" }, ...startAgents.map((a) => ({ value: a, label: hostName(a), mark: <HostMark host={a} /> }))]}
          onChange={(next) => change({ starts_with: next || null })}
        />
      </div>
      <div className="ib-co-set">
        <span>Looks after</span>
        <CoordinatorProjects coordinator={coordinator} names={projects} />
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
    <CloudChoices setup machine={coordinator.machine} value={value} onChange={onChange} />
    </>
  );
}

function Activity({ coordinator, lines, onOpen }: { coordinator: InboxCoordinator; lines: CoordinatorLines; onOpen: (thread: string) => void }) {
  const items = [...(coordinator.activity ?? [])].reverse();
  return (
    <section className="ib-co-act" aria-labelledby="ib-co-act-h">
      <h3 id="ib-co-act-h">Recent activity</h3>
      {items.length === 0 ? (
        <p className="ib-co-hint">Nothing yet.</p>
      ) : (
        <ul>
          {items.map((item, i) => {
            const line = item.thread_id ? lines.byId.get(item.thread_id) : undefined;
            const name = line ? titleOf(line.row) : '';
            const at = name ? item.text.indexOf(name) : -1;
            const link = line && (
              <button type="button" className="ib-co-link" onClick={() => onOpen(line.id)}>
                {name}
              </button>
            );
            return (
              <li key={`${item.at}-${i}`}>
                <Icon name={ACTIVITY_ICON[item.kind]} size={14} />
                <span dir="auto">
                  {at >= 0 ? (
                    <>
                      {item.text.slice(0, at)}
                      {link}
                      {item.text.slice(at + name.length)}
                    </>
                  ) : (
                    <>
                      {item.text}
                      {link && ' '}
                      {link}
                    </>
                  )}
                  {item.by && ` · by ${item.by}`}
                </span>
                <time dateTime={item.at}>{shortTime(item.at)}</time>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function CoordinatorPage({ coordinator, name, agent, lines, onOpen }: { coordinator: InboxCoordinator; name: string; agent: string | null; lines: CoordinatorLines; onOpen: (thread: string) => void }) {
  const back = useRef<HTMLButtonElement>(null);
  const phone = usePhone();
  // Never scrolled to: the window is the screen, and a focus that scrolls it leaves the page pushed off its edge.
  // The phone's Back and the desktop's are two buttons: a window that crosses between them keeps focus on the one drawn.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current && document.activeElement !== document.body) return;
    opened.current = true;
    back.current?.focus({ preventScroll: true });
  }, [phone]);
  const chat = coordinator.thread_id;
  // Back to chat, or the chat is a coordinator's no more: the page closes and focus goes to the chat's "…".
  const close = () => {
    closeCoordinatorPage(chat);
    focusChatMore(chat);
  };
  return (
    <section className="ib-pane ib-co-page" aria-label="Instructions and setup" data-coordinator-page={chat}>
      {/* The page takes this chat's place only: its own pane hides, any other pane (split view) stays. */}
      <style>{`.pn-inbox section.ib-pane[data-thread-id="${CSS.escape(chat)}"]:not(.ib-co-page){display:none}`}</style>
      <header className="ib-co-pagehead">
        {phone && (
          <button ref={back} type="button" className="ib-pback" onClick={close} aria-label={`Back to ${name}`} data-co-back="">
            <Icon name="chevL" size={20} />
            <span className="ib-pback-l" dir="auto">{name}</span>
          </button>
        )}
        <h2>
          <span dir="auto">{name}</span>
          <Icon name="chevR" size={14} />
          <span>Instructions and setup</span>
        </h2>
        <span className="ib-co-meta">
          {agent && (
            <>
              <HostMark host={agent} />
              <span>{hostName(agent)}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>{`coordinator since ${shortTime(coordinator.created_at)}`}</span>
        </span>
        {!phone && (
          <button ref={back} type="button" className="ib-co-btn ib-co-back" onClick={close} data-co-back="">
            <Icon name="back" size={14} />
            Back to chat
          </button>
        )}
      </header>
      <div className="ib-co-pagebody">
        <div className="ib-co-pagemain">
          <Instructions coordinator={coordinator} />
          <Settings coordinator={coordinator} agent={agent} lines={lines} />
          <CoordinatorRules key={coordinator.id} coordinator={coordinator} />
          <div className="ib-co-stop">
            <button type="button" className="ib-co-stopbtn" onClick={() => void stopCoordinator(coordinator)} data-co-stop="">
              {STOP_COORDINATOR}
            </button>
            <span className="ib-co-hint">The chat and its threads stay.</span>
          </div>
        </div>
        <Activity coordinator={coordinator} lines={lines} onOpen={onOpen} />
      </div>
    </section>
  );
}
