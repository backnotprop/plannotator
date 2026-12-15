/** The Inbox draws this first message. Edits belong to the same fields as Instructions and setup. */
import { useState } from 'react';
import { COORDINATOR_CAPS } from '../../shared/inbox/coordinator-fields';
import type { CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { Modal } from '../components/Updates';
import { HostMark, Icon } from '../icons';
import { ConnectAgentPill } from '../parts/ConnectAgentPill';
import { useCoordinatorComputers } from './coordinatorComputers';
import { CloudChoices } from './CoordinatorWhere';
import { TOT_ART } from './totman';
import { WelcomeTick, type ChoiceProps } from './WelcomeTick';
import { pickedWorkers, workerChoices, workerKey, type Picks, type Worker } from './workerChoices';
import css from './welcome.css?inline';

export { CloudChoices };

if (typeof document !== 'undefined' && !document.getElementById('ib-welcome-styles')) {
  const style = document.createElement('style');
  style.id = 'ib-welcome-styles';
  style.textContent = css;
  document.head.appendChild(style);
}

interface WelcomeProps extends Omit<ChoiceProps, 'setup'> {
  tot?: CoordinatorTot;
  editing?: boolean;
  noAgent?: boolean;
  busy?: boolean;
  error?: string | null;
  onBegin: () => void;
  onCancel?: () => void;
}

export function CoordinatorWelcome({ tot = 'release-captain', editing, noAgent, busy, error, onBegin, onCancel, ...choices }: WelcomeProps) {
  return (
    <section className="ib-wc" data-co-welcome={editing ? 'edit' : 'new'} aria-busy={busy} inert={busy || undefined}>
      <div className="ib-wc-hello">
        <img width={64} height={64} src={TOT_ART[tot]} alt="" draggable={false} />
        <h2>{editing ? 'How should I work?' : 'Hi, I’m your coordinator.'}</h2>
        <p>{editing
          ? 'These are your current choices. You can change them here or in Instructions and setup.'
          : 'Tell me your goal. I’ll start agents, give each one a thread beside this chat and keep you posted.'}</p>
      </div>
      <WorkerPicker {...choices} />
      <CloudChoices {...choices} />
      <label className="ib-wc-instructions">
        <span className="ib-wc-label">Anything else I should know?</span>
        <textarea
          className="ib-wc-field"
          rows={2}
          dir="auto"
          maxLength={COORDINATOR_CAPS.instructions}
          placeholder={'Merge small fixes without asking.\nUse German in chat.'}
          value={choices.value.instructions ?? ''}
          onChange={(event) => choices.onChange({ ...choices.value, instructions: event.currentTarget.value })}
        />
      </label>
      {error && <p role="alert" className="ib-wc-error">{error}</p>}
      <div className="ib-wc-actions">
        {editing && onCancel
          ? <button type="button" className="ib-wc-link" disabled={busy} onClick={onCancel}>Cancel</button>
          : <span className="ib-wc-hint">{noAgent ? 'Start an agent to send your goal.' : 'Or just type your goal below.'}</span>}
        <button type="button" className="ib-wc-begin" disabled={busy} onClick={onBegin}>{editing ? 'Save changes' : 'Begin'}</button>
      </div>
    </section>
  );
}

function WorkerRow({ worker, selected, onToggle }: { worker: Worker; selected: boolean; onToggle: () => void }) {
  return (
    <WelcomeTick checked={selected} label={`${worker.name} on ${worker.computer}`} onToggle={onToggle}>
      <HostMark host={worker.agent} noStatus />
      <span className="ib-wc-name">{worker.name}</span>
      <span className="ib-wc-on">{worker.computer}</span>
    </WelcomeTick>
  );
}

function Connect() {
  return (
    <div className="ib-wc-none">
      <div>
        <div className="ib-wc-label">No workers connected</div>
        <span className="ib-wc-hint">Paste the copied prompt into your agent.</span>
      </div>
      <ConnectAgentPill mcpCommand={null} />
    </div>
  );
}

function WorkerDialog({ ready, unavailable, initial, close, save, notices }: {
  ready: Worker[];
  unavailable: Worker[];
  initial?: Picks;
  close: () => void;
  save: (picks: Picks) => void;
  notices: string[];
}) {
  const [draft, setDraft] = useState(initial);
  const picked = pickedWorkers(ready, draft);
  return (
    <Modal className="ib-wc-dialog" label="Worker agents" testId="coordinator-workers" onClose={close} ownKeys initialFocus=".ib-wc-tick, .ib-wc-done">
      <div className="ib-dlg-head">
        <h2>Worker agents</h2>
        <button type="button" className="ib-iconbtn" aria-label="Close" onClick={close}><Icon name="x" size={18} /></button>
      </div>
      <div className="ib-wc-list">
        {ready.map((worker) => (
          <WorkerRow key={workerKey(worker)} worker={worker} selected={picked.has(worker)} onToggle={() => setDraft(picked.toggle(worker))} />
        ))}
        {unavailable.map((worker) => (
          <div className="ib-wc-problem" key={workerKey(worker)}>
            <div><HostMark host={worker.agent} noStatus /> {worker.name} · {worker.problem?.status}</div>
            <div className="ib-wc-hint">{worker.problem?.fix.split('`').map((part, i) => i % 2 ? <code key={i}>{part}</code> : part)}</div>
          </div>
        ))}
        {notices.map((notice, i) => <p className="ib-wc-hint" key={i}>{notice}</p>)}
        {!ready.length && !unavailable.length && <Connect />}
      </div>
      <div className="ib-wc-actions">
        <span className="ib-wc-hint">{picked.count} selected</span>
        <button type="button" className="ib-wc-begin ib-wc-done" onClick={() => draft && draft !== initial ? save(draft) : close()}>Done</button>
      </div>
    </Modal>
  );
}

/** A single row even for a dozen workers. Only the chooser lists every computer and every fix. */
export function WorkerPicker({ value, onChange, machine, setup, computers: supplied }: ChoiceProps) {
  const own = useCoordinatorComputers(!supplied, machine);
  const computers = supplied ?? own;
  const cloud = useCloudAgentsOn();
  const workers = workerChoices(computers, cloud && (!value.cloud || value.cloud.providers.includes('boat')));
  const ready = workers.filter((worker) => !worker.problem);
  const unavailable = workers.filter((worker) => worker.problem);
  const notices = computers.flatMap((computer) => {
    if (computer.away) return [`${computer.name} is away. Its agents will show when it’s back.`];
    if (computer.launchOff) return [`Turn on starting agents in Settings → Agents on ${computer.name}.`];
    if (computer.workersPending) return [`Checking agents on ${computer.name}…`];
    return [];
  });
  const [open, setOpen] = useState(false);
  const save = (workers: Picks) => {
    setOpen(false);
    onChange({ ...value, workers });
  };
  const picked = pickedWorkers(ready, value.workers);
  const summary = picked.all && ready.length > 1 ? `All ${ready.length} ready` : `${picked.count} selected`;
  const pending = !computers.length || (!workers.length && computers.some((computer) => computer.workersPending));
  const group = workers.length > 1 || notices.length > 0;
  const first = unavailable[0];
  const choose = () => setOpen(true);

  let body;
  if (setup) {
    body = (
      <button type="button" aria-haspopup="dialog" className="ib-co-pick" data-co-workers="" aria-label={`Worker agents: ${pending ? 'Checking agents…' : summary}`} disabled={pending} onClick={choose}>
        <span className="ib-co-pickl">{pending ? 'Checking agents…' : summary}</span><Icon name="chevD" size={13} />
      </button>
    );
  } else if (pending) {
    body = <div role="status" className="ib-wc-hint">Checking agents…</div>;
  } else if (!workers.length) {
    body = (
      <div className="ib-wc-roster">
        {computers.some((one) => !one.launchOff && !one.away) && <Connect />}
        {notices[0] && <p className="ib-wc-hint">{notices[0]} {notices.length > 1 && <button type="button" className="ib-wc-link" onClick={choose}>Details</button>}</p>}
      </div>
    );
  } else {
    body = (
      <div className="ib-wc-roster" role="group" aria-label="Worker agents">
        <div className="ib-wc-label">{workers.length === 1 ? 'Should I use this agent?' : 'Should I use these agents?'}</div>
        {!group && ready[0] && <WorkerRow worker={ready[0]} selected={picked.has(ready[0])} onToggle={() => save(picked.toggle(ready[0]))} />}
        {group && ready.length > 0 && (
          <div className="ib-wc-group">
            <WelcomeTick checked={picked.all || (picked.count ? 'mixed' : false)} label="Use all available agents" onToggle={() => save(picked.all ? [] : picked.selectAll())}>
              <span className="ib-wc-marks" aria-hidden="true">
                {ready.slice(0, 4).map((worker) => <HostMark key={workerKey(worker)} host={worker.agent} noStatus />)}
              </span>
              {summary}
            </WelcomeTick>
            <button type="button" aria-haspopup="dialog" className="ib-wc-link" onClick={choose}>Choose <Icon name="chevR" size={13} /></button>
          </div>
        )}
        {first && (
          <button type="button" className="ib-wc-fix" aria-haspopup="dialog" onClick={choose}>
            <HostMark host={first.agent} noStatus />
            <span className="ib-wc-name">{first.name}{unavailable.length > 1 && ` + ${unavailable.length - 1}`}</span>
            <span className="ib-wc-on">{unavailable.length > 1 ? 'Unavailable' : first.problem?.status}</span>
            <span className="ib-wc-link">{unavailable.length > 1 ? 'Details' : first.problem?.action}</span>
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      {body}
      {open && (
        // A shortcut from the chooser must never send the New coordinator message behind it.
        <div style={{ display: 'contents' }} onKeyDown={(event) => event.stopPropagation()}>
          <WorkerDialog ready={ready} unavailable={unavailable} notices={notices} initial={value.workers} save={save} close={() => setOpen(false)} />
        </div>
      )}
    </>
  );
}
