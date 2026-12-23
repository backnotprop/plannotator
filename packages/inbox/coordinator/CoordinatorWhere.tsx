/** The welcome and "Where it starts agents" share the choices on the coordinator's own computer. */
import { useEffect, useState } from 'react';
import { QUESTION_FIELD } from '@plannotator/ui/components/blocks/QuestionBlock';
import type { InboxCloudLinked, InboxCloudProvider } from '@plannotator/core/inbox-cloud-accounts';
import { CloudAccountMark } from '../cloud/accountMarks';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { linkedMachineFacts } from '../inboxUrl';
import { WelcomeTick, type ChoiceProps } from './WelcomeTick';
import { cloudLinkedUrl, cloudReachable, heldCloudLinked, readCloudLinked } from './cloudLinked';

const PLACE = { boat: 'boat', conductor: 'Conductor' } as const;

export function CloudChoices({ value, onChange, machine = null, setup }: ChoiceProps) {
  const reachable = cloudReachable(useCloudAgentsOn(), machine);
  const url = cloudLinkedUrl(machine);
  const [view, setView] = useState<{ url: string; linked: InboxCloudLinked['linked'] | null } | null>(() => (heldCloudLinked(url) !== undefined ? { url, linked: heldCloudLinked(url)! } : null));
  useEffect(() => {
    if (!reachable) return;
    let live = true;
    void readCloudLinked(url).then((linked) => live && setView({ url, linked }));
    return () => {
      live = false;
    };
  }, [url, reachable]);

  if (!reachable || !view || view.url !== url || !view.linked) return null;
  const accounts = view.linked;
  if (!accounts.length) {
    if (setup) return null;
    return (
      <p className="ib-wc-hint">
        I see you don’t have cloud set up. If you did, I could use boat or Conductor.{' '}
        {machine ? (
          <>Set them up in Settings → Cloud agents on {linkedMachineFacts(machine)?.name ?? 'the linked computer'}.</>
        ) : (
          <a className="ib-wc-link" href="#settings/cloud-agents">Set up cloud agents</a>
        )}
      </p>
    );
  }

  const linked = accounts.map((one) => one.provider);
  const { providers, rule } = value.cloud ?? { providers: linked, rule: '' };
  const update = (next: InboxCloudProvider[], text: string) => onChange({ ...value, cloud: { providers: next, rule: text } });
  const choice = (provider: InboxCloudProvider) => {
    const checked = providers.includes(provider);
    const face = (
      <>
        <span className={setup ? 'ib-co-cmark' : 'ib-wc-cloud-mark'}><CloudAccountMark provider={provider} /></span>
        {PLACE[provider]}
      </>
    );
    if (!linked.includes(provider)) return <span className="ib-co-setl">{face}</span>;
    return (
      <WelcomeTick key={provider} checked={checked} onToggle={() => update(checked ? providers.filter((p) => p !== provider) : [...providers, provider], rule)}>
        {face}
      </WelcomeTick>
    );
  };
  const rules = linked.some((p) => providers.includes(p)) && (
    <CloudRule key={url} rule={rule} setup={setup} change={(text) => update(providers, text)} />
  );
  if (!setup) {
    return (
      <div className="ib-wc-cloud">
        <div className="ib-wc-label">Should I use {linked.map((one) => PLACE[one]).join(' and ')} too?</div>
        <div className="ib-wc-providers">{linked.map(choice)}</div>
        {rules}
      </div>
    );
  }
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-where-h" data-co-where="">
      <h3 id="ib-co-where-h">Where it starts agents</h3>
      <p className="ib-co-hint">It considers your computer’s load, account limits and usage, and follows your rules.</p>
      {(['boat', 'conductor'] as const).map((provider) => {
        const account = accounts.find((l) => l.provider === provider);
        return (
          <div className="ib-co-set" key={provider} data-co-where-account={provider}>
            {choice(provider)}
            {account || machine ? (
              <span className="ib-co-hint">{account ? `Linked${account.account ? ` · ${account.account}` : ''}` : 'Not linked'}</span>
            ) : (
              <a className="ib-co-link" href="#settings/cloud-agents">Link in Settings → Cloud agents</a>
            )}
          </div>
        );
      })}
      {rules}
    </section>
  );
}

/** The welcome owns a draft. Setup saves directly, so commit a complete edit there. */
function CloudRule({ rule, setup, change }: { rule: string; setup?: boolean; change: (text: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (setup && draft === null) {
    return (
      <div className="ib-wc-rule">
        <div className="ib-co-sech">
          <h3>Cloud rules</h3>
          <button type="button" className="ib-co-btn" aria-label="Edit cloud rules" onClick={() => setDraft(rule)}>Edit</button>
        </div>
        {rule ? <p className="ib-co-instr" dir="auto">{rule}</p> : <p className="ib-co-hint">No rules yet.</p>}
      </div>
    );
  }
  const save = () => {
    if (draft !== null && draft !== rule) change(draft);
    setDraft(null);
  };
  return (
    <div className="ib-wc-rule">
      <input
        className={QUESTION_FIELD}
        aria-label="Rules for cloud agents"
        placeholder="Any rules for cloud agents?"
        value={draft ?? rule}
        onChange={(event) => setup ? setDraft(event.currentTarget.value) : change(event.currentTarget.value)}
        autoFocus={setup}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (setup) save();
        }}
      />
      {setup && (
        <div className="ib-co-editbar">
          <button type="button" className="ib-co-btn ib-co-primary" onClick={save}>Save</button>
          <button type="button" className="ib-co-btn ib-co-quiet" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}
