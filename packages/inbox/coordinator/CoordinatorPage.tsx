/**
 * A coordinator's own page, "Instructions and setup" (docs/agent-guides/inbox-coordinator.md; the owner's yes on the
 * drawn page, 2026-12-03): the person's own instructions (kept in the Inbox, edited in place), how it runs (the agent
 * it starts threads with, how many at once, whether it starts or proposes first, what it looks after), its recent
 * activity, and Stop being a coordinator. Reached from the chat's "…" menu; it takes the chat's place until Back to
 * chat. Reminders are not drawn yet: nothing sets one.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxCoordinator, InboxCoordinatorActivity, InboxCoordinatorSettings } from '../../shared/inbox/coordinator-types';
import { COORDINATOR_CAPS, COORDINATOR_DEFAULT_SETTINGS } from '../../shared/inbox/coordinator-fields';
import { HostMark, Icon } from '../icons';
import { shortTime } from '../format';
import { hostName } from '../components/NewMessage';
import { titleOf } from '../components/rowParts';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import { coordinatorWrites } from './coordinatorStore';
import type { CoordinatorLines } from './useCoordinatorLines';

let pageOf: string | null = null;
const pageListeners = new Set<() => void>();
const setPage = (thread: string | null) => {
  pageOf = thread;
  for (const listener of pageListeners) listener();
};
/** Opens (a chat's thread id) or closes (null) the page. */
export const openCoordinatorPage = (thread: string | null) => setPage(thread);
export const useCoordinatorPageOpen = (thread: string): boolean =>
  useSyncExternalStore(
    (listener) => {
      pageListeners.add(listener);
      return () => pageListeners.delete(listener);
    },
    () => pageOf === thread,
    () => false,
  );

const AGENTS = ['claude-code', 'codex', 'pi', 'opencode'] as const;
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
      .catch((error: Error) => setFailed(error.message));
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

function Settings({ coordinator }: { coordinator: InboxCoordinator }) {
  const s: InboxCoordinatorSettings = coordinator.settings ?? COORDINATOR_DEFAULT_SETTINGS;
  const change = (patch: Partial<InboxCoordinatorSettings>) => void coordinatorWrites.settings(coordinator.id, patch).catch(() => {});
  const list = useListModel(useQueryClient());
  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of list?.sections ? gridRows(list.sections) : []) if (row.project) seen.set(row.project.id, row.project.name);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list?.sections]);
  const scope = s.looks_after === 'all' ? 'all' : (s.looks_after[0] ?? 'all');
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-runs-h">
      <h3 id="ib-co-runs-h">How it runs</h3>
      <div className="ib-co-set">
        <label htmlFor="ib-co-agent">Starts new threads with</label>
        <span className="ib-co-pick">
          {s.starts_with && <HostMark host={s.starts_with} />}
          <select id="ib-co-agent" value={s.starts_with ?? ''} onChange={(e) => change({ starts_with: e.target.value || null })}>
            <option value="">The chat's agent</option>
            {AGENTS.map((a) => (
              <option key={a} value={a}>
                {hostName(a)}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="ib-co-set">
        <label htmlFor="ib-co-max">At most open at once</label>
        <select id="ib-co-max" value={s.max_open} onChange={(e) => change({ max_open: Number(e.target.value) })} data-co-max="">
          {Array.from({ length: COORDINATOR_CAPS.max_open_max }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div className="ib-co-set">
        <span id="ib-co-before">Before starting a thread</span>
        <span className="ib-co-seg" role="group" aria-labelledby="ib-co-before">
          <button type="button" aria-pressed={s.before_start === 'starts'} onClick={() => change({ before_start: 'starts' })}>
            Starts by itself
          </button>
          <button type="button" aria-pressed={s.before_start === 'proposes'} onClick={() => change({ before_start: 'proposes' })}>
            Proposes first
          </button>
        </span>
      </div>
      <div className="ib-co-set">
        <label htmlFor="ib-co-scope">Looks after</label>
        <select id="ib-co-scope" value={scope} onChange={(e) => change({ looks_after: e.target.value === 'all' ? 'all' : [e.target.value] })}>
          <option value="all">All projects</option>
          {projects.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>
    </section>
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
  useEffect(() => back.current?.focus(), []);
  return (
    <section className="ib-pane ib-co-page" aria-label="Instructions and setup" data-coordinator-page="">
      <header className="ib-co-pagehead">
        <h2>
          <span>{name}</span>
          <Icon name="chevR" size={14} />
          <span>Instructions and setup</span>
        </h2>
        {agent && (
          <span className="ib-co-meta">
            <HostMark host={agent} />
            {hostName(agent)}
          </span>
        )}
        <span className="ib-co-meta">{`coordinator since ${shortTime(coordinator.created_at)}`}</span>
        <button ref={back} type="button" className="ib-co-btn ib-co-back" onClick={() => openCoordinatorPage(null)} data-co-back="">
          <Icon name="back" size={14} />
          Back to chat
        </button>
      </header>
      <div className="ib-co-pagebody">
        <div className="ib-co-pagemain">
          <Instructions coordinator={coordinator} />
          <Settings coordinator={coordinator} />
          <div className="ib-co-stop">
            <button type="button" className="ib-co-stopbtn" onClick={() => void coordinatorWrites.end(coordinator.id).then(() => openCoordinatorPage(null)).catch(() => {})} data-co-stop="">
              Stop being a coordinator
            </button>
            <span className="ib-co-hint">The chat and its threads stay.</span>
          </div>
        </div>
        <Activity coordinator={coordinator} lines={lines} onOpen={onOpen} />
      </div>
    </section>
  );
}
