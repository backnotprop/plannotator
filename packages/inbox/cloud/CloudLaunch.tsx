import { useEffect, useRef, useState } from 'react';
import type { InboxCloudAgentView } from '@plannotator/core/inbox-cloud';
import { inboxApi, type CloudAgentsModel } from '../api';
import { Icon } from '../icons';
import { errorText, noEnter } from './cloudShared';
import { CloudLine } from './CloudWake';

type OnModel = (model: CloudAgentsModel) => void;

/** Where an environment pairing starts new sessions. Drawn only for a host whose CLI can start one. */
export function CloudLaunchRow({ agent, onModel }: { agent: InboxCloudAgentView; onModel: OnModel }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const launch = agent.launch;
  if (!launch) return null;
  if (open) {
    return (
      <LaunchForm
        agent={agent}
        onModel={(model) => {
          onModel(model);
          setOpen(false);
        }}
        onCancel={() => {
          setOpen(false);
          requestAnimationFrame(() => opener.current?.focus());
        }}
      />
    );
  }
  const said = !launch.environment
    ? 'Not set. Add a self-hosted environment, and a message to this pairing starts a session there.'
    : launch.ready
      ? `A message to this pairing starts a session in ${launch.environment}.`
      : 'Claude Code isn’t on this computer’s PATH, so it can’t start sessions.';
  return (
    <CloudLine k="New sessions" v={said} data={{ 'data-cloud-launch': launch.environment ? (launch.ready ? 'ready' : 'no-cli') : 'unset' }}>
      <button ref={opener} type="button" className="ib-btn" onClick={() => setOpen(true)} data-cloud-launch-open="">
        {launch.environment ? 'Change' : 'Set up'}
      </button>
    </CloudLine>
  );
}

function LaunchForm({ agent, onModel, onCancel }: { agent: InboxCloudAgentView; onModel: OnModel; onCancel: () => void }) {
  const [environment, setEnvironment] = useState(agent.launch?.environment ?? '');
  const [folder, setFolder] = useState(agent.launch?.folder ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const save = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    inboxApi
      .setCloudLaunch(agent.session, environment.trim(), folder.trim())
      .then(onModel)
      .catch((cause) => {
        setError(errorText(cause));
        setBusy(false);
      });
  };
  return (
    <div className="ib-cl-wake" data-cloud-launch-form="">
      <span className="ib-cl-k">New sessions</span>
      <p className="ib-cl-p">Claude Code starts sessions from this computer only in a self-hosted environment. A session works on the repository of the thread’s project, or of the folder below when that project is not a checkout.</p>
      <label className="ib-mfield">
        <span className="ib-l">Environment id</span>
        <input ref={first} type="text" className="ib-fbk-contact ib-mono" placeholder="ccpool_…" spellCheck={false} autoComplete="off" value={environment} readOnly={busy} onChange={(event) => setEnvironment(event.target.value)} onKeyDown={noEnter} data-cloud-launch-environment="" />
      </label>
      <label className="ib-mfield">
        <span className="ib-l">Folder (optional)</span>
        <input type="text" className="ib-fbk-contact ib-mono" placeholder="/Users/you/src/repo" spellCheck={false} autoComplete="off" value={folder} readOnly={busy} onChange={(event) => setFolder(event.target.value)} onKeyDown={noEnter} data-cloud-launch-folder="" />
      </label>
      {error && (
        <div className="ib-callout ib-err" role="alert">
          <Icon name="xCircle" />
          <span>{error}</span>
        </div>
      )}
      <div className="ib-mform-f">
        <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ib-btn ib-pri" disabled={busy} onClick={save} data-cloud-launch-save="">
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
