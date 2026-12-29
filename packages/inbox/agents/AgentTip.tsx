/**
 * An agent's tooltip: its icon and name, what it is and its model, where it runs, what it is doing. The icon opens it
 * by itself (icons.tsx draws `AgentTipHit` over every icon of one agent), a list row's tiles open it for the row's
 * agents (`RowAgentsTip`), and the sidebar's card is the same lines with a few more (`SidebarAgentTip`).
 *
 * Only one thing opens: an icon inside something that opens its own (another tooltip's trigger, a menu's option, a
 * card) stays quiet, asked of the page when the tooltip would open. An icon waits as a list's tooltips do (RowTip.tsx
 * `lazy`): the agents' list is read, and watched, only by a tooltip on screen.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Tooltip } from '@plannotator/ui/components/Tooltip';
import { tooltipContainerOf } from '@plannotator/ui/components/HostTitle';
import { noHover } from '@plannotator/ui/utils/textCut';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, inboxAgentsOwed, onInboxAgentsRead, onInboxAgentsSet, readOwedInboxAgents, withGivenNames, withPastCap } from '../agentsList';
import type { MachineView } from '../api';
import { useKeyboardHeld } from '../components/keyboardOn';
import { RowTip } from '../components/RowTip';
import { HostMark } from '../icons';
import { machinesModel, type MachinesModel } from '../machines';
import { sessionProjectOf } from '../projectPictures';
import { labelOf, useSessionLabels } from '../sessionLabels';
import { useAgentTurn } from './activity';
import { givenName, useAgentNames } from './agentNames';
import { agentCardFacts, agentFacts, contextRow, agentRowName, keptAgentFacts, listedAgent, listsEveryAgent, type AgentEntry, type AgentFacts } from './model';
import { rexMarkWords, shownMarkOf } from './rexMark';

const Machines = createContext<MachinesModel | null>(null);

/** Around the window: the computers a tooltip names, and the one tooltip for keyboard focus. */
export function AgentTipScope({ machines, children }: { machines: MachinesModel; children: ReactNode }) {
  return (
    <Machines.Provider value={machines}>
      {children}
      <FocusedAgentTip />
    </Machines.Provider>
  );
}

/** Who an icon stands for: `id`, any id the agent has; the rest is what the icon's own place knows of it. */
export interface TipAgent {
  id: string | null | undefined;
  host: string | null | undefined;
  name?: string | null;
  /** The computer it is on, by name, when its message says one. */
  on?: string | null;
}

/** What its status mark says, so the tooltip and the mark on the icon agree; null when its state says it better. */
function markWords(agent: InboxAgent): string | null {
  const mark = shownMarkOf(agent, true);
  if (!mark || !agent.live || mark.where === 'inbox') return null;
  if (mark.state !== 'blocked' && (agent.state === 'waiting' || !agent.rex_mark)) return null;
  return rexMarkWords(mark);
}

function useTipFacts(): (who: TipAgent) => { facts: AgentFacts; agent: InboxAgent | null; machine: string | null } {
  const read = useSyncExternalStore(onInboxAgentsSet, inboxAgentsNow, inboxAgentsNow);
  const owed = useSyncExternalStore(onInboxAgentsRead, inboxAgentsOwed, inboxAgentsOwed);
  const names = useAgentNames();
  const labels = useSessionLabels();
  const machines = useContext(Machines) ?? machinesModel(null);
  const groups = withGivenNames(withPastCap(read), names);
  return ({ id, host, name, on }) => {
    const found = listedAgent(groups, id ?? null);
    if (found) {
      const facts = agentFacts({ agent: found.agent, name: agentRowName(found.agent) }, machines.all.find((m) => m.id === found.machine) ?? null, undefined, markWords(found.agent));
      return { facts: owed ? { ...facts, state: null, turn: undefined } : facts, agent: found.agent, machine: found.machine };
    }
    const kept = {
      host: host ?? null,
      name: id ? (givenName(names, id) ?? labelOf(labels, id) ?? name ?? null) : (name ?? null),
      project: id ? (sessionProjectOf(id)?.name ?? null) : null,
      machine: on ?? null,
      ended: !!id && !owed && !id.startsWith('launch:') && listsEveryAgent(groups, machines),
    };
    return { facts: keptAgentFacts(kept), agent: null, machine: null };
  };
}

/** A line that wraps breaks after its dot, never before it. */
const DOT = '\u00a0· ';

function Head({ facts, id, host }: { facts: AgentFacts; id: string | null | undefined; host: string | null | undefined }) {
  return (
    <span className="ib-agtip-h">
      <HostMark host={host} agent={id} tip={false} />
      <span className="ib-agtip-id">
        <bdi className="ib-agtip-t">{facts.title}</bdi>
        {facts.kind && <span className="ib-agtip-s">{facts.kind.replaceAll(' · ', DOT)}</span>}
      </span>
    </span>
  );
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <span className="ib-agtip-dl">
      {rows.map(([key, value]) => (
        <span key={key} className="ib-agtip-r">
          <span className="ib-agtip-k">{key}</span>
          <bdi className="ib-agtip-v">{value}</bdi>
        </span>
      ))}
    </span>
  );
}

interface CardProps {
  facts: AgentFacts;
  agent: InboxAgent | null;
  machine: string | null;
  id: string | null | undefined;
  host: string | null | undefined;
  rows?: [string, string][];
}

function Card({ facts, agent, machine, id, host, rows = [] }: CardProps) {
  const turn = useAgentTurn(facts.turn ? agent : null, machine);
  const working = facts.turn === 'working' || turn !== null;
  // Kept while it is open, so the words of its work never change its size.
  const wide = useRef(false);
  wide.current ||= working;
  return (
    <span className="ib-agtip" data-agent-tip-card="" data-at-work={wide.current ? '' : undefined}>
      <Head facts={facts} id={id} host={host} />
      {(facts.where || facts.runs || facts.state || working) && (
        <span className="ib-agtip-b">
          {facts.where && <bdi className="ib-agtip-s">{facts.where}</bdi>}
          {facts.runs && <bdi className="ib-agtip-s">{facts.runs}</bdi>}
          {working ? <span className="ib-agtip-now">{turn ? `Working · ${turn}` : 'Working'}</span> : facts.state && <span>{facts.state}</span>}
        </span>
      )}
      {rows.length > 0 && <Rows rows={rows} />}
    </span>
  );
}

export function AgentTip(who: TipAgent) {
  const { facts, agent, machine } = useTipFacts()(who);
  return <Card facts={facts} agent={agent} machine={machine} id={who.id} host={agent?.host ?? who.host} rows={agent ? contextRow(agent) : []} />;
}

/** The most agents a row's tooltip names; the rest are "+N more". */
const TIP_AGENTS = 6;

type LastWriter = { host: string | null; name?: string | null; session?: string };

/** Who of the thread's agents wrote last: by its session, else (an older Inbox) the only one of its host and name. */
function wroteLast<T extends { who: TipAgent; agent: InboxAgent | null }>(each: readonly T[], last: LastWriter | undefined): T | undefined {
  if (each.length === 1) return each[0];
  if (!last) return undefined;
  if (last.session) return each.find(({ who, agent }) => who.id === last.session || agent?.session === last.session);
  const like = each.filter(({ who }) => who.host === last.host && (!last.name || !who.name || who.name === last.name));
  return like.length === 1 ? like[0] : undefined;
}

/** Beside its project, an agent with no name of its own (the list calls it by its project) is titled by its tool. */
function besideProject(facts: AgentFacts, agent: InboxAgent | null, project: string | undefined): AgentFacts {
  if (!project || !facts.kind || (facts.title !== project && facts.title !== agent?.project?.name)) return facts;
  const [tool, ...rest] = facts.kind.split(' · ');
  return { ...facts, title: tool!, kind: rest.join(' · ') || null };
}

/** A list row's agents, the one that wrote last first, each one's name and what it is, then the thread's `project`. One agent and no project: its own tooltip. */
export function RowAgentsTip({ agents, last, project }: { agents: readonly TipAgent[]; last?: LastWriter; project?: string }) {
  const factsOf = useTipFacts();
  // A conversation that went on under a new session id is one agent.
  const seen = new Set<string>();
  const each = agents.map((who) => ({ who, ...factsOf(who) })).filter(({ who, agent }) => {
    const key = agent?.id ?? who.id;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const only = each.length === 1 && !project ? each[0]! : null;
  if (only) return <Card facts={only.facts} agent={only.agent} machine={only.machine} id={only.who.id} host={only.agent?.host ?? only.who.host} rows={only.agent ? contextRow(only.agent) : []} />;
  const wrote = wroteLast(each, last);
  const ordered = wrote ? [wrote, ...each.filter((one) => one !== wrote)] : each;
  const shown = ordered.length > TIP_AGENTS ? ordered.slice(0, TIP_AGENTS - 1) : ordered;
  return (
    <span className="ib-agtip" data-agent-tip-card="" data-many="" data-wrote={wrote ? '' : undefined}>
      {shown.map(({ who, facts, agent }, i) => (
        <Head key={who.id ?? i} facts={besideProject(facts, agent, project)} id={who.id} host={agent?.host ?? who.host} />
      ))}
      {each.length > shown.length && <span className="ib-agtip-s">+{each.length - shown.length} more</span>}
      {project && <Rows rows={[['Project', project]]} />}
    </span>
  );
}

export function SidebarAgentTip({ entry, machine }: { entry: AgentEntry; machine: MachineView | null }) {
  const facts = agentCardFacts(entry, machine, undefined, markWords(entry.agent));
  return <Card facts={facts} agent={entry.agent} machine={entry.machine} id={entry.agent.id} host={entry.agent.host} rows={facts.rows} />;
}

/**
 * What opens something of its own over the icon, or is itself a card that says who. Not the reply's "to" chip, whose
 * tooltip is only its own name when cut: base-ui leaves that one shut while the icon's is open.
 */
const TAKEN = '[data-base-ui-tooltip-trigger]:not([data-recipient-chip]), button[aria-expanded="true"], [data-tip-wrap], [role="option"], [role^="menuitem"], [data-pn-tooltip], [data-tag-peek]';

const opensHere = (hit: Element) => !hit.parentElement?.closest(TAKEN);

/** Over an agent's icon, its status mark included: rested on, it opens the agent's tooltip; a press on it is the icon's. */
export function AgentTipHit({ id, host, name, on }: TipAgent) {
  return (
    <RowTip lazy yields when={opensHere} content={<AgentTip id={id} host={host} name={name} on={on} />}>
      <span className="ib-mk-hit" onPointerEnter={readOwedInboxAgents} data-agent-tip={id ?? ''} data-tip-host={host ?? undefined} data-tip-name={name ?? undefined} data-tip-on={on ?? undefined} />
    </RowTip>
  );
}

/** Rows a key steps through say who wrote them in their own name: no tooltip at each step. */
const ROWS = '.ib-fline, [data-thread-id]';

/** The one agent icon in a control keyboard focus is on, when nothing else opens for it. */
function focusedHit(held: Element | null): HTMLElement | null {
  if (!held || noHover() || !held.matches('button, a[href]') || held.getAttribute('aria-expanded') === 'true' || held.closest(ROWS)) return null;
  const hits = held.querySelectorAll<HTMLElement>('[data-agent-tip]');
  return hits.length === 1 && opensHere(hits[0]!) ? hits[0]! : null;
}

/**
 * Keyboard focus on a control that holds an agent's icon opens that agent's tooltip over the icon. One for the window,
 * so an icon pays nothing for it; the next key, a move of the pointer or a scroll takes it away.
 */
function FocusedAgentTip() {
  const held = useKeyboardHeld();
  const [done, setDone] = useState<Element | null>(null);
  const hit = held === done ? null : focusedHit(held);
  useEffect(() => {
    setDone(null);
    if (!held) return;
    const stop = () => setDone(held);
    const events = ['keydown', 'pointermove', 'pointerdown', 'scroll'] as const;
    for (const event of events) document.addEventListener(event, stop, true);
    return () => {
      for (const event of events) document.removeEventListener(event, stop, true);
    };
  }, [held]);
  useEffect(() => {
    if (hit) readOwedInboxAgents();
  }, [hit]);
  if (!hit) return null;
  const { left, top, width, height } = hit.getBoundingClientRect();
  const { agentTip, tipHost: host, tipName: name, tipOn: on } = hit.dataset;
  return (
    <Tooltip wide forceOpen escapePassesThrough container={tooltipContainerOf(hit)} content={<AgentTip id={agentTip || null} host={host} name={name} on={on} />}>
      <span aria-hidden="true" style={{ position: 'fixed', left, top, width, height, pointerEvents: 'none' }} />
    </Tooltip>
  );
}
