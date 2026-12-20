import { createContext, useContext } from 'react';
import { useInboxAgents } from '../agentsList';
import { HostMark } from '../icons';
import { useAgentStatusOn } from './agentStatus';
import type { MachinesModel } from '../machines';
import { agentCardFacts, findListedAgent, type AgentCardFacts, type AgentWho } from './agentCardFacts';

export const CardMachines = createContext<MachinesModel | null>(null);

export function AgentCardView({ facts }: { facts: AgentCardFacts }) {
  return (
    <div className="ib-agc" data-agent-card="">
      <div className="ib-agc-head">
        <span className="ib-agc-mark" aria-hidden="true">
          <HostMark host={facts.mark} tip={false} />
        </span>
        <span className="ib-agc-id">
          <bdi className="ib-agc-name">{facts.name}</bdi>
          {facts.sub && <bdi className="ib-agc-sub">{facts.sub}</bdi>}
        </span>
      </div>
      {facts.state && (
        <div className="ib-agc-state" data-agent-card-tone={facts.tone}>
          <span className="ib-agc-dot" aria-hidden="true" />
          <bdi>{facts.state}</bdi>
        </div>
      )}
      {facts.rows.length > 0 && (
        <dl className="ib-agc-rows">
          {facts.rows.map(([key, value]) => (
            <div key={key} className="ib-agc-r" data-agent-card-row={key}>
              <dt>{key}</dt>
              <dd>
                <bdi>{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

const CARDS_SHOWN = 3;

export function AgentCards({ who }: { who: readonly AgentWho[] }) {
  const groups = useInboxAgents(true);
  const machines = useContext(CardMachines);
  const statusOn = useAgentStatusOn();
  const shown = who.slice(0, CARDS_SHOWN);
  const more = who.length - shown.length;
  return (
    <div className="ib-agcs" data-agent-cards={who.length}>
      {shown.map((one, i) => (
        <AgentCardView key={one.key ?? one.session ?? i} facts={agentCardFacts(one, findListedAgent(one, groups, machines?.self ?? null), machines, statusOn)} />
      ))}
      {more > 0 && <div className="ib-agcs-more">{more === 1 ? '1 more agent' : `${more} more agents`}</div>}
    </div>
  );
}
