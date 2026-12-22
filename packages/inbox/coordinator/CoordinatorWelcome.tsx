/** The Inbox draws this first message. Edits belong to the same fields as Instructions and setup. */
import { useState, type ReactNode } from 'react';
import { inboxApi, post } from '../api';
import { QUESTION_FIELD } from '@plannotator/ui/components/blocks/QuestionBlock';
import { COORDINATOR_CAPS } from '../../shared/inbox/coordinator-fields';
import type { CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { Modal } from '../components/Updates';
import { HostMark, Icon } from '../icons';
import { ConnectAgentPill } from '../parts/ConnectAgentPill';
import { linkedMachineIds, inboxUrl } from '../inboxUrl';
import { readComputers, useCoordinatorComputers, type Computers } from './coordinatorComputers';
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

/** What is above it: nothing yet, the goal it started with, or a chat that was already going. */
export type FirstGoal = 'none' | 'sent' | 'chat';
const GOAL: Record<FirstGoal, string> = { none: 'Tell me your goal. ', sent: 'I’m on your goal. ', chat: '' };

interface WelcomeProps extends Omit<ChoiceProps, 'setup'> {
  tot?: CoordinatorTot;
  /** The face the header shows when it is not a Tot (an agent's own face): drawn in place of the Tot. */
  mark?: ReactNode;
  goal?: FirstGoal;
  /** Answered: its choices in one line, with Change. */
  settled?: boolean;
  onEdit?: () => void;
  error?: string | null;
}

export function CoordinatorWelcome({ tot = 'release-captain', mark, goal = 'none', settled, error, onEdit, ...choices }: WelcomeProps) {
  return (
    <section className="ib-wc" data-co-welcome={settled ? 'settled' : 'open'}>
      <div className="ib-wc-hello">
        {mark ?? <img width={44} height={44} src={TOT_ART[tot]} data-co-tot={tot} alt="" draggable={false} />}
        <h2>Hi, I’m your coordinator.</h2>
        <p>{GOAL[goal]}I’ll start agents, give each one a thread beside this chat and keep you posted.</p>
      </div>
      {settled ? (
        <div className="ib-wc-card ib-wc-settled">
          <WorkerPicker {...choices} settled />
          <button type="button" className="ib-wc-link" data-welcome-open="" onClick={onEdit}>Change</button>
        </div>
      ) : (
        <div className="ib-wc-card">
          <WorkerPicker {...choices} />
          <CloudChoices {...choices} />
          <FullPermissions computers={choices.computers ?? []} machine={choices.machine ?? null} />
          <label className="ib-wc-instructions">
            <span className="ib-wc-label">Anything else I should know?</span>
            <textarea
              className={`${QUESTION_FIELD} ib-wc-field`}
              rows={2}
              dir="auto"
              maxLength={COORDINATOR_CAPS.instructions}
              placeholder={'Merge small fixes without asking.\nUse German in chat.'}
              value={choices.value.instructions ?? ''}
              onChange={(event) => choices.onChange({ ...choices.value, instructions: event.currentTarget.value })}
            />
          </label>
        </div>
      )}
      {error && <p role="alert" className="ib-wc-error">{error}</p>}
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
export function WorkerPicker({ value, onChange, machine, setup, settled, computers: supplied }: ChoiceProps & { settled?: boolean }) {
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
  const choose = () => setOpen(true);

  let body;
  if (setup) {
    body = (
      <button type="button" aria-haspopup="dialog" className="ib-co-pick" data-co-workers="" aria-label={`Worker agents: ${pending ? 'Checking agents…' : summary}`} disabled={pending} onClick={choose}>
        <span className="ib-co-pickl">{pending ? 'Checking agents…' : summary}</span><Icon name="chevD" size={13} />
      </button>
    );
  } else if (settled) {
    const used = ready.filter((worker) => picked.has(worker));
    body = (
      <span className="ib-wc-using">
        <span className="ib-wc-marks" aria-hidden="true">{used.slice(0, 4).map((worker) => <HostMark key={workerKey(worker)} host={worker.agent} noStatus />)}</span>
        {pending ? 'Checking agents…' : used.length ? `Using ${used.length === 1 ? used[0]!.name : `${used.length} agents`}` : 'No agents picked'}
      </span>
    );
  } else if (pending) {
    // The same two lines as the answer, so nothing under them moves when it comes.
    body = (
      <div className="ib-wc-roster" role="status">
        <div className="ib-wc-label">Should I use these agents?</div>
        <div className="ib-wc-hint ib-wc-wait">Checking agents…</div>
      </div>
    );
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

const FULL_NOTE = {
  needs_consent: 'accept its bypass notice once in Terminal to use this. Until then its sessions start without it.',
  bypass_off: 'bypass mode is turned off in your Claude Code settings, so its sessions start without it.',
} as const;

/**
 * Settings → Agents' "Start new sessions with full permissions" on each computer this window can reach whose agents ask
 * first. The card shows it only while one does (once pressed it stays, so it can be pressed back); `always`, the setup
 * page, shows it on too.
 */
export function FullPermissions({ computers, machine, always }: { computers: Computers; machine: string | null; always?: boolean }) {
  const [sending, setSending] = useState<boolean | null>(null);
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = linkedMachineIds();
  const reachable = computers.filter((one) => typeof one.asksFirst === 'boolean' && !one.launchOff && !one.away && (one.self || linked.includes(one.machine)));
  const asking = reachable.filter((one) => one.asksFirst);
  if (!reachable.length || (!always && !asking.length && !pressed)) return null;
  const on = sending ?? !asking.length;
  const noted = on && sending === null ? reachable.find((one) => one.fullNote) : undefined;
  const toggle = async () => {
    if (sending !== null) return;
    const want = !on;
    const targets = reachable.filter((one) => one.asksFirst === want);
    setPressed(true);
    setSending(want);
    setError(null);
    try {
      await Promise.all(targets.map((one) => (one.self ? inboxApi.launchSettings(want) : post(inboxUrl('/launch/settings', undefined, one.machine), { full_permissions: want }))));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    await readComputers(machine);
    setSending(null);
  };
  const tick = <WelcomeTick checked={on} onToggle={() => void toggle()}>Bypass agent permissions</WelcomeTick>;
  const note = noted?.fullNote && `Claude Code${noted.self ? '' : ` on ${noted.name}`}: ${FULL_NOTE[noted.fullNote]}`;
  if (always) {
    return (
      <>
        <div className="ib-co-set" data-co-full={on ? 'on' : 'off'}>{tick}</div>
        {note && <p className="ib-co-hint ib-co-full-note">{note}</p>}
        {error && <p role="alert">{error}</p>}
      </>
    );
  }
  return (
    <div className="ib-wc-roster" data-co-full={on ? 'on' : 'off'}>
      {tick}
      {note && <p className="ib-wc-hint">{note}</p>}
      {error && <p role="alert" className="ib-wc-error">{error}</p>}
    </div>
  );
}
