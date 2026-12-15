import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { INBOX_PROMPT_HOSTS, type InboxPromptsChange, type InboxPromptsSettings } from '@plannotator/core/inbox-types';
import { ruleLinesOf } from '../agentRules';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { inboxApi, type MachineView } from '../api';
import { useAgentNames } from '../agents/agentNames';
import { agentOwnName } from '../agents/model';
import { inboxAgentsFlat, useInboxAgentsWho, withPastCap } from '../agentsList';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { useCoordinators } from '../coordinator/coordinatorStore';
import { changeDecision, decisionRows, decisionName, readAgentDecisions, type AgentDecision, type HistoryPage } from '../agentDecisions';
import { clockTime, dayWords, fullTime } from '../format';
import { HostMark, Icon } from '../icons';

type OnPrompts = (next: InboxPromptsSettings) => void;

type Rules = InboxPromptsSettings['rules'];
type Restore = NonNullable<InboxPromptsChange['inbox']>['restore_rule'];

function restorePoint(rules: Rules, row: AgentDecision): Restore {
  const saved = rules?.saved_by?.find((r) => r.text === row.text && r.at === row.at && r.session === row.agent.session);
  if (!rules || !saved) return;
  const slots = (['shared', ...INBOX_PROMPT_HOSTS] as const).filter((slot) =>
    ruleLinesOf(slot === 'shared' ? rules.shared : rules.runtimes[slot]).some((line) => line.trimEnd() === row.text),
  );
  return slots.length ? { ...saved, slots } : undefined;
}

const DecisionRow = memo(function DecisionRow({
  row,
  name,
  hidden,
  coordinator,
  machine,
  rules,
  onPrompts,
}: {
  row: AgentDecision;
  name: string;
  hidden: boolean;
  coordinator?: InboxCoordinator;
  machine?: string;
  rules?: Rules;
  onPrompts?: OnPrompts;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Restore>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const retry = useRef<{ words: string; key: string } | null>(null);
  const change = useRef<HTMLButtonElement>(null);

  const edit = (next: string | null) => {
    setError('');
    setNotice('');
    setDraft(next);
    if (next === null) change.current?.focus();
  };

  async function send() {
    const words = draft?.trim();
    if (!words || busy || !row.message_id) return;
    setBusy(true);
    setError('');
    if (retry.current?.words !== words) retry.current = { words, key: newUuid() };
    try {
      const result = await changeDecision(row, coordinator, words, retry.current.key);
      retry.current = null;
      edit(null);
      setNotice(result.held ? 'Waiting for the other computer' : `Sent to ${name}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t send. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleRule() {
    setBusy(true);
    setError('');
    try {
      const original = removed ? undefined : restorePoint(rules, row);
      if (!removed && !original) throw new Error('This rule has changed. Reopen Agent decisions to refresh it.');
      const inbox = removed ? { restore_rule: removed } : { remove_rule: row.text };
      const { prompts } = await inboxApi.savePrompts({ inbox });
      onPrompts?.(prompts);
      setRemoved(original);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t save the rule. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <li hidden={hidden} className="ib-ad-row" data-removed={removed ? '' : undefined}>
      <div className="ib-ad-meta">
        <span className="ib-ad-who">
          <HostMark host={row.agent.host} agent={row.agent.session} noStatus />
          <bdi>{name}</bdi>
        </span>
        {row.coordinator && name !== 'Coordinator' && <span>Coordinator</span>}
        {row.project && row.project.name !== row.thread.subject && row.project.name !== name && <bdi>{row.project.name}</bdi>}
        {machine && (
          <span>
            <Icon name="system" size={14} />
            <bdi>{machine}</bdi>
          </span>
        )}
        <time dateTime={row.at} title={fullTime(row.at)}>
          {clockTime(row.at)}
        </time>
      </div>
      <p dir="auto">{row.text}</p>
      <div className="ib-ad-actions">
        {row.thread && (
          <a href={`#thread=${row.thread.id}&msg=${row.message_id}`}>
            <bdi>{row.thread.subject && row.thread.subject !== row.text && row.thread.subject !== name ? row.thread.subject : 'Open thread'}</bdi>
            <Icon name="arrowUpRight" size={13} />
          </a>
        )}
        {row.rule ? (
          <button type="button" disabled={busy} onClick={() => void toggleRule()}>
            {removed ? 'Undo' : 'Remove rule'}
          </button>
        ) : (
          row.message_id && (
            <button type="button" ref={change} disabled={busy} onClick={() => edit(draft === null ? '' : null)}>
              {draft === null ? (
                <>
                  <Icon name="reply" size={15} />
                  Change
                </>
              ) : (
                'Cancel'
              )}
            </button>
          )
        )}
      </div>
      {draft !== null && (
        <form
          className="ib-ad-compose"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            autoFocus
            dir="auto"
            rows={2}
            aria-label={`Reply to ${name}`}
            placeholder="What should change?"
            value={draft}
            readOnly={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="ib-btn ib-pri ib-sm" disabled={busy || !draft.trim()}>
            {busy ? 'Sending…' : `Send to ${name}`}
          </button>
        </form>
      )}
      {(notice || removed) && <small role="status">{removed ? 'Rule removed' : notice}</small>}
      {error && <small role="alert">{error}</small>}
    </li>
  );
});

/** Opened on demand. No subscription, unread state or background read in the Inbox. */
export function AgentDecisions({ machines, rules, onPrompts }: { machines: readonly MachineView[]; rules?: Rules; onPrompts?: OnPrompts }) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [agent, setAgent] = useState('');
  const given = useAgentNames();
  const agents = useInboxAgentsWho(true);
  const labels = useMemo(() => {
    const labels = new Map(given);
    for (const agent of inboxAgentsFlat(withPastCap(agents))) {
      const label = agentOwnName(agent);
      if (!label) continue;
      for (const id of [agent.session, ...(agent.continues ?? [])]) {
        if (!labels.has(id)) labels.set(id, label);
      }
    }
    return labels;
  }, [agents, given]);
  const coordinators = useCoordinators();
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    // Render the first page immediately. Search and agent filters cover the entire history.
    async function read() {
      let data = await readAgentDecisions(controller.signal);
      while (!controller.signal.aborted) {
        setPage(data);
        const before = data.decided.at(-1)?.at;
        if (!data.more || !before) return;
        const next = await readAgentDecisions(controller.signal, before);
        if (!next.decided.length || next.decided.at(-1)!.at >= before) {
          if (next.away.length) setPage({ ...data, away: [...new Set([...data.away, ...next.away])] });
          return;
        }
        data = { ...next, rules: data.rules, decided: data.decided.concat(next.decided), away: [...new Set([...data.away, ...next.away])] };
      }
    }
    read().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  const rows = useMemo(() => (page ? decisionRows(page) : []), [page]);
  const names = useMemo(() => [...new Set(rows.map((row) => decisionName(row, labels)))].sort((a, b) => a.localeCompare(b)), [rows, labels]);
  const selected = names.includes(agent) ? agent : '';
  if (!page && !failed) return <div className="ib-skel" aria-label="Loading decisions" />;

  const linked = new Map(machines.filter((m) => !m.self).map((m) => [m.id, m.name]));
  const query = search.trim().toLocaleLowerCase();
  const days = new Map<string, { row: AgentDecision; name: string; hidden: boolean; machine?: string }[]>();
  const now = new Date();
  for (const row of rows) {
    const name = decisionName(row, labels);
    const machine = linked.get(row.machine ?? '');
    const hidden =
      (!!selected && name !== selected) ||
      (!!query && ![row.text, name, row.thread?.subject, row.project?.name, machine].some((s) => s?.toLocaleLowerCase().includes(query)));
    const day = dayWords(row.at, now);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push({ row, name, hidden, machine });
  }
  const visible = [...days].some(([, entries]) => entries.some((entry) => !entry.hidden));
  const away = page?.away.map((id) => linked.get(id) || 'Linked computer').join(', ');
  return (
    <div className="ib-ad">
      {(failed || away) && (
        <div className="ib-callout" role="alert">
          {failed ? 'Couldn’t load decisions.' : `${away} unavailable.`}{' '}
          <button className="ib-btn ib-sm" onClick={() => setAttempt((i) => i + 1)}>
            Try again
          </button>
        </div>
      )}
      {rows.length > 3 && (
        <div className="ib-ad-find">
          <Icon name="search" size={17} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search decisions"
            aria-label="Search decisions"
          />
          {names.length > 1 && (
            <select value={selected} aria-label="Filter by agent" onChange={(e) => setAgent(e.target.value)}>
              <option value="">All agents</option>
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
        </div>
      )}
      {!visible && !failed && !away && (
        <p className="ib-ad-empty" role="status">
          {rows.length ? 'No matching decisions.' : 'No agent decisions yet.'}
        </p>
      )}
      {[...days].map(([day, entries]) => (
        <section hidden={!entries.some((entry) => !entry.hidden)} key={day} className="ib-sgroup">
          <h2>{day}</h2>
          <ul className="ib-card">
            {entries.map((entry) => (
              <DecisionRow
                key={entry.row.id}
                {...entry}
                coordinator={entry.row.coordinator ? coordinators.byId.get(entry.row.coordinator) : undefined}
                rules={entry.row.rule ? rules : undefined}
                onPrompts={onPrompts}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
