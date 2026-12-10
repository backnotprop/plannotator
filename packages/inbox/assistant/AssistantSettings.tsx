import { useEffect, useRef, useState } from 'react';
import { usePhone } from '../phone';
import { RunsAs, useLaunchBlock } from '../scheduled/EditorParts';
import { saveAssistant, useAssistantState, type AssistantState } from './assistantStore';
import { AssistantMark } from './AssistantMark';
import './assistant.css';

/**
 * Settings → Inbox assistant (docs/agent-guides/inbox-assistant.md): who it runs as, with the same Runs as picker a
 * routine uses. Shown only while its Experimental switch (Settings → Capabilities → Experimental) is on, which is its
 * one on/off; nothing, and no read, while that is off.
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
  // None saved yet: the agent Runs as shows is the one it runs as, saved once (New message then offers it in To).
  const offered = useRef<string | null>(null);
  useEffect(() => {
    if (state.agent || !agent || offered.current === agent) return;
    offered.current = agent;
    save({ agent });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.agent, agent]);
  return (
    <section className="ib-sgroup" data-settings-assistant="" aria-labelledby="ib-g-assistant">
      <h2 id="ib-g-assistant" className="ib-assistant-h">
        <AssistantMark />
        Inbox assistant
      </h2>
      <p>Send a New message to Inbox assistant and it picks the agent or thread it goes to. Your words go there exactly as you wrote them.</p>
      {(agent || error) && (
        <div className="ib-card">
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
      )}
    </section>
  );
}
