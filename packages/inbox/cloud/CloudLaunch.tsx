import { useEffect, useRef, useState } from 'react';
import type { InboxCloudAgentView } from '@plannotator/core/inbox-cloud';
import { inboxApi, type CloudAgentsModel } from '../api';
import { Icon } from '../icons';
import { errorText, noEnter } from './cloudShared';
import { CloudLine } from './CloudWake';

type OnModel = (model: CloudAgentsModel) => void;

const TAGGED = 'Tagged in a project’s thread, it starts in that project.';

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
  const unavailable = agent.wake_blocked ?? 'This computer can’t start one';
  const said = !launch.ready
    ? `${unavailable}, so a message to this pairing can’t start a session.`
    : launch.folder
      ? `A message here starts a new session in ${launch.folder}. ${TAGGED}`
      : `Set a folder, and a message here starts a new session in it. ${TAGGED}`;
  return (
    <CloudLine k="New sessions" v={said} data={{ 'data-cloud-launch': launch.ready ? 'ready' : 'no-cli' }}>
      <button ref={opener} type="button" className="ib-btn" onClick={() => setOpen(true)} data-cloud-launch-open="">
        {launch.folder ? 'Change folder' : 'Set a folder'}
      </button>
    </CloudLine>
  );
}

function LaunchForm({ agent, onModel, onCancel }: { agent: InboxCloudAgentView; onModel: OnModel; onCancel: () => void }) {
  const [folder, setFolder] = useState(agent.launch?.folder ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onModel(await inboxApi.setCloudLaunch(agent.session, folder.trim()));
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <div className="ib-cl-wake" data-cloud-launch-form="">
      <span className="ib-cl-k">New sessions</span>
      <p className="ib-cl-p">A new session works on the repository of the thread’s project. For a thread whose project is not a checkout, it uses this folder’s repository. Leave it empty to clear it.</p>
      <label className="ib-mfield">
        <span className="ib-l">Folder</span>
        <input ref={first} type="text" className="ib-fbk-contact ib-mono" placeholder="/Users/you/src/repo" spellCheck={false} autoComplete="off" value={folder} readOnly={busy} onChange={(event) => setFolder(event.target.value)} onKeyDown={noEnter} data-cloud-launch-folder="" />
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
