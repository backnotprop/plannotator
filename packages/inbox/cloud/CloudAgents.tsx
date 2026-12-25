import { useCallback, useEffect, useRef, useState } from 'react';
import { INBOX_CLOUD_PRESET_LABELS, INBOX_CLOUD_PRESETS, type InboxCloudSetup } from '@plannotator/core/inbox-cloud';
import { inboxApi, type CloudAgentsModel } from '../api';
import { HostMark, Icon } from '../icons';
import { CloudAgentCard } from './CloudAgentCard';
import { CloudPairForm } from './CloudPairForm';
import type { Fresh } from './cloudShared';

const LIVE_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;
const EXAMPLES = new Intl.ListFormat('en', { type: 'disjunction' }).format(
  INBOX_CLOUD_PRESETS.filter((id) => id !== 'other').map((id) => (id === 'claude-routine' ? 'a Claude Code routine' : INBOX_CLOUD_PRESET_LABELS[id])),
);

/** `grouped`: under its own heading, below "Start agents in the cloud". Alone on the page it has none. */
export function CloudAgentsSection({ grouped = false }: { grouped?: boolean }) {
  const [model, setModel] = useState<CloudAgentsModel | null>(null);
  const [hidden, setHidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<Record<string, Fresh>>({});
  const addButton = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      setModel(await inboxApi.cloudAgents());
    } catch {
      setHidden(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const agents = model?.agents.filter((agent) => !agent.parent) ?? [];
  const live = !!model && (Object.keys(fresh).length > 0 || agents.some((agent) => agent.link.state !== 'connected'));
  useEffect(() => {
    if (!model || model.agents.length === 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void inboxApi.cloudAgents().then(setModel, () => {});
    }, live ? LIVE_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [model?.agents.length, live]);

  if (hidden || !model || (model.available === false && agents.length === 0)) return null;

  const opened = (session: string, setup: InboxCloudSetup | null) => setFresh((all) => ({ ...all, [session]: { setup } }));
  const closed = (session: string) =>
    setFresh((all) => {
      const { [session]: _gone, ...rest } = all;
      return rest;
    });
  const empty = agents.length === 0;

  return (
    <section className={`ib-sgroup${grouped ? '' : ' ib-sgroup-first'}`} data-settings-cloud="" aria-label={grouped ? undefined : 'Cloud agents'}>
      {grouped && (
        <>
          <h2>Paired agents</h2>
          <p>An agent in the cloud or on a server, such as {EXAMPLES}, that reads and writes across this Inbox.</p>
        </>
      )}
      <div className="ib-agents ib-cl-card">
        {agents.map((agent) => (
          <CloudAgentCard
            key={agent.session}
            agent={agent}
            fresh={fresh[agent.session] ?? null}
            onModel={setModel}
            onSetup={(setup) => opened(agent.session, setup)}
            onDone={() => closed(agent.session)}
          />
        ))}
        {adding ? (
          <CloudPairForm
            onCancel={() => {
              setAdding(false);
              requestAnimationFrame(() => addButton.current?.focus());
            }}
            onPaired={(next, session, setup) => {
              setModel(next);
              setAdding(false);
              opened(session, setup);
            }}
          />
        ) : empty ? (
          <div className="ib-prow">
            <HostMark host="cloud" big />
            <span className="ib-txt">
              <span className="ib-l">No cloud agent paired yet</span>
              <span className="ib-desc">Each one posts under its own name and can read and write across this Inbox.</span>
            </span>
            <span className="ib-ctl">
              <button ref={addButton} type="button" className="ib-btn ib-pri" onClick={() => setAdding(true)} data-cloud-pair-start="">
                Pair a cloud agent
              </button>
            </span>
          </div>
        ) : (
          <button ref={addButton} type="button" className="ib-cl-add" onClick={() => setAdding(true)} data-cloud-pair-start="">
            <Icon name="plus" size={15} /> Pair another cloud agent
          </button>
        )}
      </div>
    </section>
  );
}
