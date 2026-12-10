import { useState } from 'react';
import { Switch } from '../components/SoundRow';
import { usePhone } from '../phone';
import { RunsAs, useLaunchBlock } from '../scheduled/EditorParts';
import { saveAssistant, useAssistantState, type AssistantState } from './assistantStore';
import { AssistantMark } from './AssistantMark';
import './assistant.css';

/**
 * Settings → Inbox assistant (experimental switch `assistant`; docs/agent-guides/inbox-assistant.md): on or off, and who
 * it runs as, with the same Runs as picker a routine uses. Nothing, and no read, while the switch is off.
 */
export function AssistantSettings() {
  const state = useAssistantState();
  return state ? <AssistantSection state={state} /> : null;
}

function AssistantSection({ state }: { state: AssistantState }) {
  const block = useLaunchBlock();
  const phone = usePhone();
  const [error, setError] = useState<string | null>(null);
  const agent = state.agent ?? block?.launch?.agents[0]?.agent ?? null;
  const save = (change: Parameters<typeof saveAssistant>[0]) => {
    setError(null);
    saveAssistant(change).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Not saved.'));
  };
  return (
    <section className="ib-sgroup" data-settings-assistant="" aria-labelledby="ib-g-assistant">
      <h2 id="ib-g-assistant" className="ib-assistant-h">
        <AssistantMark />
        Inbox assistant
      </h2>
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l" id="ib-assistant-label">Inbox assistant</span>
            <span className="ib-desc">Send a New message to Inbox assistant and it picks the agent or thread it goes to. Your words go there exactly as you wrote them.</span>
          </span>
          <span className="ib-ctl">
            <Switch on={state.on} labelledBy="ib-assistant-label" disabled={!agent} onClick={() => save({ on: !state.on, ...(state.agent ? {} : agent ? { agent } : {}) })} />
          </span>
        </div>
        {agent && (
          <div className="ib-prow" data-assistant-runs-as="">
            <RunsAs block={block} agent={agent} model={state.model} effort={state.effort} phone={phone} onChange={(next) => save({ agent: next.agent, model: next.model ?? null, effort: next.effort ?? null })} />
          </div>
        )}
        {error && (
          <p className="ib-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
