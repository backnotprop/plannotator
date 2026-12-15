/**
 * The coordinator's page, "Where it starts agents" (Cloud agents plan, step 3; moved here from Settings → Cloud agents
 * at the owner's word, 2026-12-15: only the coordinator reads them). Besides when the person asks: long work, a busy
 * computer, new work while it sleeps, and the service each agent starts on. Each choice is one menu, Off among them.
 * Kept on the coordinator's own computer (`GET`/`POST /api/inbox/cloud-accounts/rules`, a linked one's through its
 * door, mark `cloud-rules`) and shown once boat or Conductor is linked there. The coordinator reads them (server
 * inbox-coordinator-cloud.ts); nothing starts in the cloud from them yet, and the section says so.
 */
import { useEffect, useState } from 'react';
import { INBOX_CLOUD_AGENTS, INBOX_CLOUD_BUSY_AGENTS, INBOX_CLOUD_LONG_MINUTES, type InboxCloudProvider, type InboxCloudRules, type InboxCloudRulesView } from '@plannotator/core/inbox-cloud-accounts';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { get, post } from '../api';
import { CloudAccountMark } from '../cloud/accountMarks';
import { HostMark } from '../icons';
import { hasMachineMark, inboxUrl } from '../inboxUrl';
import { CoordinatorPick } from './CoordinatorPick';

const AGENT = { 'claude-code': 'Claude Code', codex: 'Codex' } as const;
const PLACE: Record<InboxCloudProvider, string> = { boat: 'boat', conductor: 'Conductor' };
const minutes = (m: number) => (m === 60 ? '1 hour' : `${m} min`);

export function CoordinatorCloudRules({ coordinator }: { coordinator: InboxCoordinator }) {
  const machine = coordinator.machine ?? null;
  const reachable = !machine || hasMachineMark(machine, 'cloud-rules');
  const url = inboxUrl('/cloud-accounts/rules', undefined, machine);
  const [view, setView] = useState<InboxCloudRulesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!reachable) return;
    let live = true;
    get<InboxCloudRulesView>(url).then(
      (answer) => live && setView(answer),
      () => live && setView(null),
    );
    return () => {
      live = false;
    };
  }, [url, reachable]);
  if (!view?.linked?.length) return null;
  const rules = view.rules;
  const change = async (next: InboxCloudRules) => {
    const before = view;
    setView({ ...view, rules: next });
    setError(null);
    try {
      setView(await post<InboxCloudRulesView>(url, { rules: next }));
    } catch {
      setView(before);
      setError('Not saved. Try again.');
    }
  };
  const off = (on: boolean, value: number) => (on ? String(value) : 'off');
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-cloud-h" data-co-cloud-rules="">
      <h3 id="ib-co-cloud-h">Where it starts agents</h3>
      <p className="ib-co-hint">On this computer, and in the cloud when you ask or one of these applies. Cloud starts are not on yet, so for now every agent starts here.</p>
      <div className="ib-co-set">
        <span>Work longer than</span>
        <CoordinatorPick
          label="Work longer than"
          value={off(rules.long_work.on, rules.long_work.minutes)}
          options={[{ value: 'off', label: 'Off' }, ...INBOX_CLOUD_LONG_MINUTES.map((m) => ({ value: String(m), label: minutes(m) }))]}
          onChange={(next) => void change({ ...rules, long_work: next === 'off' ? { ...rules.long_work, on: false } : { on: true, minutes: Number(next) as InboxCloudRules["long_work"]["minutes"] } })}
        />
      </div>
      <div className="ib-co-set">
        <span>More agents running here than</span>
        <CoordinatorPick
          label="More agents running here than"
          value={off(rules.busy.on, rules.busy.agents)}
          options={[{ value: 'off', label: 'Off' }, ...INBOX_CLOUD_BUSY_AGENTS.map((n) => ({ value: String(n), label: String(n) }))]}
          onChange={(next) => void change({ ...rules, busy: next === 'off' ? { ...rules.busy, on: false } : { on: true, agents: Number(next) as InboxCloudRules["busy"]["agents"] } })}
        />
      </div>
      <div className="ib-co-set">
        <span>While this computer sleeps</span>
        <CoordinatorPick
          label="While this computer sleeps"
          value={rules.asleep.on ? 'on' : 'off'}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ]}
          onChange={(next) => void change({ ...rules, asleep: { on: next === 'on' } })}
        />
      </div>
      {INBOX_CLOUD_AGENTS.map((agent) => (
        <div className="ib-co-set" key={agent} data-cloud-where={agent}>
          <span className="ib-co-setl">
            <HostMark host={agent} />
            {AGENT[agent]} starts on
          </span>
          <CoordinatorPick
            label={`${AGENT[agent]} starts on`}
            value={rules.where[agent]}
            options={(['boat', 'conductor'] as const).map((p) => ({ value: p, label: view.linked.includes(p) ? PLACE[p] : `${PLACE[p]} (not linked)`, mark: <span className="ib-co-cmark"><CloudAccountMark provider={p} /></span> }))}
            onChange={(place) => void change({ ...rules, where: { ...rules.where, [agent]: place } })}
          />
        </div>
      ))}
      {error && (
        <div className="ib-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
