import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxCloudAgentView, InboxCloudSetup } from '@plannotator/core/inbox-cloud';
import { InboxApiError, InboxHeldError, post } from '../api';
import { CopyBox } from '../cloud/CloudSetup';
import { Modal } from '../components/Updates';
import { Icon } from '../icons';
import { inboxUrl } from '../inboxUrl';
import { errorText } from '../toastError';
import { CLAUDE_CLOUD_PAGE, type ClaudeCloudPairing } from './claudeCloud';
import './claudeCloud.css';

type ClaudeCloudSteps = Extract<InboxCloudSetup, { kind: 'steps' }>['steps'];
type Read = { pairing: ClaudeCloudPairing; steps: ClaudeCloudSteps };

/**
 * Claude cloud's one setup, the first time it is picked in To: what to paste into the environment on claude.ai. The steps
 * hold the pairing, which is shown once: it lives in this sheet's state alone and goes with it.
 */
export function ClaudeCloudSetup({ machine, machineName, focusAfter, onMade, onDone, onClose }: { machine: string | null; machineName: string | null; focusAfter: () => HTMLElement | null; onMade: (pairing: ClaudeCloudPairing) => void; onDone: (pairing: ClaudeCloudPairing) => void; onClose: () => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  const made = useRef(onMade);
  const here = machineName ?? 'This computer';
  const ask = useCallback(async () => {
    setError(null);
    try {
      const { agent, setup } = await post<{ agent: InboxCloudAgentView; setup: InboxCloudSetup | null }>(inboxUrl('/cloud-agents', undefined, machine), { preset: 'claude-environment' });
      if (setup?.kind !== 'steps') return setError(`${here} could not reach the relay. Check that it is online, then try again.`);
      const pairing = { session: agent.session, name: agent.name, connected: false };
      made.current(pairing);
      setRead({ pairing, steps: setup.steps });
    } catch (cause) {
      setError(cause instanceof InboxApiError && !(cause instanceof InboxHeldError) ? errorText(cause, 'That did not work. Try again.') : `${here} did not answer. Try again.`);
    }
  }, [machine, here]);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void ask();
  }, [ask]);
  return (
    // Its keys and pastes are its own: Cmd/Ctrl+Enter here never sends the message behind it.
    <div className="ib-ccs-own" onKeyDown={(event) => event.key !== 'Escape' && event.stopPropagation()} onPaste={(event) => event.stopPropagation()}>
      <Modal label="Set up Claude cloud" onClose={onClose} testId="claude-cloud-setup" className="ib-ccs" ownKeys initialFocus="[data-claude-cloud-page]" fallbackFocus={focusAfter}>
        <h2>Set up Claude cloud</h2>
        <p className="ib-ccs-lead">Once, on claude.ai. Then sessions there can write to you here.</p>
        <ol className="ib-ccs-steps">
          <li>
            <a className="ib-btn ib-ccs-page" href={CLAUDE_CLOUD_PAGE} target="_blank" rel="noreferrer noopener" data-claude-cloud-page="">
              Open claude.ai/code <Icon name="external" size={14} />
            </a>
            <p>Under the message box, open the environment list and press the settings icon beside yours.</p>
          </li>
          {read?.steps.map((step) => (
            <li key={step.id}>
              {step.before && <p>{step.before}</p>}
              <CopyBox text={step.text} data={step.id} label={step.label} />
            </li>
          ))}
          {!read && (
            <li data-claude-cloud-wait="">
              {error ? (
                <p role="alert" className="ib-ccs-error">
                  {error}{' '}
                  <button type="button" className="ib-lnk" onClick={() => void ask()} data-claude-cloud-retry="">
                    Try again
                  </button>
                </p>
              ) : (
                <p role="status">Making your pairing…</p>
              )}
            </li>
          )}
          {read && (
            <li>
              <p>
                Press <b>Save changes</b>. With more than one environment, run <code>/remote-env</code> in Claude Code and pick this one.
              </p>
            </li>
          )}
        </ol>
        <p className="ib-ccs-note">Everyone who uses that environment can read this pairing, and so your Inbox. Use one that is only yours.</p>
        <div className="ib-dlg-f ib-ccs-foot">
          <span className="ib-ccs-next">Then send your message. It starts the first session.</span>
          <button type="button" className="ib-btn ib-ghost" onClick={onClose} data-claude-cloud-cancel="">
            Cancel
          </button>
          <button type="button" className="ib-btn ib-pri" disabled={!read} onClick={() => read && onDone(read.pairing)} data-claude-cloud-done="">
            Done
          </button>
        </div>
      </Modal>
    </div>
  );
}
