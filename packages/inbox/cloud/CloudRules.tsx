/**
 * Settings → Cloud agents → "When to use the cloud" (Cloud agents plan, step 3; the approved Settings mock): besides
 * when the person asks, long work, a busy computer and new work while it sleeps, and the service each agent starts on.
 * Saved on each change (`POST /api/inbox/cloud-accounts/rules`); the coordinator reads them (server
 * inbox-coordinator-cloud.ts). Nothing starts in the cloud from them yet, and the page says so.
 */
import { useState } from 'react';
import { INBOX_CLOUD_AGENTS, INBOX_CLOUD_BUSY_AGENTS, INBOX_CLOUD_LONG_MINUTES, type InboxCloudAccounts, type InboxCloudAgent, type InboxCloudProvider, type InboxCloudRules } from '@plannotator/core/inbox-cloud-accounts';
import { post } from '../api';
import { HostMark } from '../icons';
import { inboxUrl } from '../inboxUrl';

const AGENT: Record<InboxCloudAgent, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };
const PLACE: Record<InboxCloudProvider, string> = { boat: 'boat', conductor: 'Conductor' };
const minutesWord = (m: number) => (m === 60 ? '1 hour' : `${m} min`);

function Seg<T extends string | number>({ label, name, choices, value, words, onPick }: { label: string; name: string; choices: readonly T[]; value: T; words: (choice: T) => string; onPick: (choice: T) => void }) {
  return (
    <span className="ib-seg" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <label key={String(choice)} className="ib-seg-o" data-on={value === choice ? '' : undefined}>
          <input type="radio" name={name} checked={value === choice} onChange={() => onPick(choice)} />
          {words(choice)}
        </label>
      ))}
    </span>
  );
}

export function CloudRulesSection({ model, onModel }: { model: InboxCloudAccounts; onModel: (next: InboxCloudAccounts) => void }) {
  const [error, setError] = useState<string | null>(null);
  const rules = model.rules;
  const change = async (next: InboxCloudRules) => {
    onModel({ ...model, rules: next });
    setError(null);
    try {
      onModel(await post<InboxCloudAccounts>(inboxUrl('/cloud-accounts/rules'), { rules: next }));
    } catch {
      onModel(model);
      setError('Not saved. Try again.');
    }
  };
  const toggle = (label: string, on: boolean, flip: () => void) => <button type="button" role="switch" className="ib-sw" aria-checked={on} aria-label={label} onClick={flip} />;
  return (
    <section className="ib-sgroup" data-settings-cloud-rules="">
      <h2>When to use the cloud</h2>
      <p>When you ask for it, and also as below. For now the coordinator only reads these: every agent still starts on this computer.</p>
      <div className="ib-agents ib-cl-card">
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l">For long work</span>
            <span className="ib-desc">Work the coordinator expects to take longer than this.</span>
          </span>
          <span className="ib-ctl">
            <Seg label="Longer than" name="ib-cloud-long" choices={INBOX_CLOUD_LONG_MINUTES} value={rules.long_work.minutes} words={minutesWord} onPick={(minutes) => void change({ ...rules, long_work: { ...rules.long_work, minutes } })} />
            {toggle('For long work', rules.long_work.on, () => void change({ ...rules, long_work: { ...rules.long_work, on: !rules.long_work.on } }))}
          </span>
        </div>
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l">When this computer is busy</span>
            <span className="ib-desc">More than this many agents running here.</span>
          </span>
          <span className="ib-ctl">
            <Seg label="More than" name="ib-cloud-busy" choices={INBOX_CLOUD_BUSY_AGENTS} value={rules.busy.agents} words={String} onPick={(agents) => void change({ ...rules, busy: { ...rules.busy, agents } })} />
            {toggle('When this computer is busy', rules.busy.on, () => void change({ ...rules, busy: { ...rules.busy, on: !rules.busy.on } }))}
          </span>
        </div>
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l">While this computer sleeps</span>
            <span className="ib-desc">New work starts in the cloud.</span>
          </span>
          <span className="ib-ctl">{toggle('While this computer sleeps', rules.asleep.on, () => void change({ ...rules, asleep: { on: !rules.asleep.on } }))}</span>
        </div>
        {INBOX_CLOUD_AGENTS.map((agent) => (
          <div className="ib-prow" key={agent} data-cloud-where={agent}>
            <HostMark host={agent} />
            <span className="ib-txt">
              <span className="ib-l">{AGENT[agent]}</span>
              <span className="ib-desc">Starts on {PLACE[rules.where[agent]]}{model.accounts.some((a) => a.provider === rules.where[agent] && a.linked) ? '.' : ', once it is linked.'}</span>
            </span>
            <span className="ib-ctl">
              <Seg label={`Where ${AGENT[agent]} starts`} name={`ib-cloud-where-${agent}`} choices={['boat', 'conductor'] as const} value={rules.where[agent]} words={(p) => PLACE[p]} onPick={(place) => void change({ ...rules, where: { ...rules.where, [agent]: place } })} />
            </span>
          </div>
        ))}
      </div>
      {error && (
        <div className="ib-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
