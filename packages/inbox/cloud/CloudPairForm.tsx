import { useEffect, useRef, useState } from 'react';
import { inboxCloudHostOf, inboxCloudSessionKindOf, INBOX_CLOUD_PRESET_LABELS, type InboxCloudPreset, type InboxCloudSetup } from '@plannotator/core/inbox-cloud';
import { inboxApi, type CloudAgentsModel } from '../api';
import { HostMark, Icon } from '../icons';
import { errorText, noEnter } from './cloudShared';

/** One tile per product. A product with more than one way to pair (Claude Code) asks which after its tile. */
const KIND_FAMILIES: readonly { label: string; presets: readonly InboxCloudPreset[] }[] = [
  { label: 'Claude Code', presets: ['claude-routine', 'claude-environment'] },
  { label: INBOX_CLOUD_PRESET_LABELS['grok-bot'], presets: ['grok-bot'] },
  { label: INBOX_CLOUD_PRESET_LABELS.muse, presets: ['muse'] },
  { label: INBOX_CLOUD_PRESET_LABELS.hermes, presets: ['hermes'] },
  { label: INBOX_CLOUD_PRESET_LABELS.openclaw, presets: ['openclaw'] },
  { label: INBOX_CLOUD_PRESET_LABELS['chatgpt-dot'], presets: ['chatgpt-dot'] },
  { label: INBOX_CLOUD_PRESET_LABELS.other, presets: ['other'] },
];

const KIND_WAYS: Partial<Record<InboxCloudPreset, { title: string; line: string }>> = {
  'claude-environment': { title: 'Cloud sessions', line: 'Every claude.ai/code session in an environment becomes its own agent.' },
  'claude-routine': { title: 'Routine', line: 'One agent you name, woken through its API trigger.' },
};

function KindPicker({ value, disabled, onChange }: { value: InboxCloudPreset; disabled: boolean; onChange: (preset: InboxCloudPreset) => void }) {
  const family = KIND_FAMILIES.find((f) => f.presets.includes(value)) ?? KIND_FAMILIES[0]!;
  return (
    <fieldset className="ib-cl-kinds-f" disabled={disabled}>
      <legend className="ib-l">Kind</legend>
      <div className="ib-cl-kinds">
        {KIND_FAMILIES.map((f) => {
          const id = f.presets[0]!;
          const on = f === family;
          return (
            <label key={f.label} className="ib-cl-kind" data-on={on ? '' : undefined} data-cloud-kind={id}>
              <input type="radio" name="ib-cloud-family" value={id} checked={on} onChange={() => onChange(id)} />
              <HostMark host={inboxCloudHostOf(id)} />
              <span className="ib-cl-kind-n">{f.label}</span>
            </label>
          );
        })}
      </div>
      {family.presets.length > 1 && (
        <div className="ib-cl-ways" role="radiogroup" aria-label={`${family.label} pairs as`} data-cloud-ways="">
          {family.presets.map((id) => {
            const way = KIND_WAYS[id];
            return (
              <label key={id} className="ib-cl-way" data-on={value === id ? '' : undefined} data-cloud-way={id}>
                <input type="radio" name="ib-cloud-preset" value={id} checked={value === id} onChange={() => onChange(id)} />
                <span className="ib-cl-way-t">{way?.title ?? INBOX_CLOUD_PRESET_LABELS[id]}</span>
                {way && <span className="ib-cl-way-l">{way.line}</span>}
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

export function CloudPairForm({
  onCancel,
  onPaired,
}: {
  onCancel: () => void;
  onPaired: (model: CloudAgentsModel, session: string, setup: InboxCloudSetup | null) => void;
}) {
  const [preset, setPreset] = useState<InboxCloudPreset>('claude-routine');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), [preset]);
  const takesName = !inboxCloudSessionKindOf(preset);
  const ready = !busy && (!takesName || name.trim() !== '');

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await inboxApi.pairCloudAgent(takesName ? { name: name.trim(), preset } : { preset });
      onPaired(answer, answer.agent.session, answer.setup);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <div className="ib-mform ib-cl-pair" data-cloud-pair-form="">
      <span className="ib-cl-step-t">Pair a cloud agent</span>
      <KindPicker value={preset} disabled={busy} onChange={setPreset} />
      {takesName && (
        <label className="ib-mfield">
          <span className="ib-l">Name</span>
          <input ref={first} type="text" className="ib-fbk-contact" placeholder="Nightly fixer" maxLength={60} autoComplete="off" value={name} readOnly={busy} onChange={(event) => setName(event.target.value)} onKeyDown={noEnter} data-cloud-name="" />
        </label>
      )}
      <span className="ib-cl-note">
        {takesName ? 'It can read and write across this Inbox, under its own name.' : 'Each session’s agent is named for its repository and branch.'}
      </span>
      {error && (
        <div className="ib-callout ib-err" role="alert" data-cloud-pair-error="">
          <Icon name="xCircle" />
          <span>{error}</span>
        </div>
      )}
      <div className="ib-mform-f">
        <button type="button" className="ib-btn ib-ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className={`ib-btn ib-pri${ready ? '' : ' ib-dim'}`} aria-disabled={!ready} onClick={() => void submit()} data-cloud-pair-submit="">
          {busy ? 'Pairing…' : 'Pair'}
        </button>
      </div>
    </div>
  );
}
