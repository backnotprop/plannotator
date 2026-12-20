import { placesSaid, type AgentPlaces, ListPlaces, useAgentPlaces } from '../agents/placeMark';
import { cloneElement, memo, useContext, useRef, type ReactElement, type ReactNode, type Ref } from 'react';
import { AgentCards } from '../agents/AgentCard';
import type { AgentWho } from '../agents/agentCardFacts';
import type { InboxListRow, InboxParticipant } from '@plannotator/core/inbox-types';
import { inboxMarkHost } from '@plannotator/core/agents';
import { HostMark } from '../icons';
import { listedRexMark, rexMarkWords, useListRexMarks, useRowRexMarks } from '../agents/rexMark';
import { labelOf, shortLabel, useSessionLabels, type SessionLabels } from '../sessionLabels';
import { agentName } from '../tags';
import { RowTip } from './RowTip';
import { useKeyboardOn } from './keyboardOn';
import { useListSessionLabels } from './RowSlot';
import { rowIsScript, SCRIPT_AUTHOR_NAME } from '../scriptAuthor';

/** A script's row (scriptAuthor.ts `rowIsScript`): the project it posted in, for the tooltip. */
export type RowScript = { project: string };

/** The row's one agent (`rowAgent`): the author, or the addressee of a thread the person started. */
type RowAgent = { kind: string; host?: string | null; session?: string | null; name?: string | null };

/** A list row's script, when its tiles stand for one (`rowIsScript`). */
export function rowScriptOf(row: Pick<InboxListRow, 'participants'>, agent: RowAgent, project: string): RowScript | undefined {
  return rowIsScript(row, agent) ? { project } : undefined;
}

/** The tiles' tooltip: the agents in words; a script's says where it posted ("Script in billing-svc"). */
export function scriptTip(words: string, script: RowScript | undefined): string {
  return script ? `${words} in ${script.project}` : words;
}

/**
 * The agents in a list row, before its project, on the same grey tiles in every list row (the owner, 2026-10-31):
 * 20 px with a 13 px logo, overlapping with no cut, so every logo stays whole and the run reads as one grey shape.
 * A wide row (`RowAgents`, approval "list-rows-mail-icons", 2026-10-30): one tile per agent host, first to join first.
 * At most three tiles; past three hosts, two. Then "+N" as plain text, N counting every session not drawn as a tile,
 * a drawn host's second session too (the owner, 2026-10-31: "always show multiple agents before multiple of the
 * same"): three Claude Code sessions and a Pi are Claude, Pi, "+2"; two Claude Code sessions are Claude, "+1". The
 * project hugs its own row's tiles, 6 px after them (the owner, 2026-10-31: no column that reserves width). A
 * three-line or phone row (`RowAgentTiles`, approval "inbox-list-row-v2", 2026-10-30): one tile per agent, at most
 * two and a "+N" tile counting the other agents. Either run is one image whose name lists every agent, the hidden
 * ones too.
 */

/** A wide row draws up to three hosts' tiles; past that two. */
export const ROW_AGENT_MARKS = 3;

/** The longest session label the row's words carry, in characters; a longer one is cut in the middle. */
export const ROW_LABEL_MAX = 32;

/** One host in the row: its tile, and how many of its sessions are in the thread. */
export interface RowAgentGroup {
  host: string | null;
  /** The mark its tile draws (`inboxMarkHost`): `oh-my-pi` for a `pi` session named "Oh My Pi", after it left the agents list too. */
  mark?: string | null;
  name: string;
  sessions: number;
  /** Its first session: its tile shows that agent's chosen face (agents/agentFaces.ts). */
  session?: string | null;
  /** Every session's id ('' for one with none), first to join first: the state the words say is theirs (`rowAgentWords`). */
  ids?: string[];
  /** The labels of its sessions that have one (issue #2450), first to join first; absent or empty: none named. */
  labels?: string[];
  /** A script's post (scriptAuthor.ts): the terminal mark, named "Script". */
  script?: true;
}

/**
 * The row's agents by host, first to join first. `participants` holds every session when the thread has two or
 * more (the server's `participants`); otherwise the row's one agent (`rowAgent`: the author, or the addressee of
 * a thread the person started). Hosts are told apart by their names, so two spellings of one host
 * (`claude`, `claude-code`) are one tile. A one-agent row's name is its agent's, else its latest reply's (`last_agent`).
 */
export function rowAgentGroups(
  participants: readonly InboxParticipant[] | undefined,
  agent: RowAgent,
  labels: SessionLabels = {},
  script = false,
  lastAgent?: InboxListRow['last_agent'],
): RowAgentGroup[] {
  if (script) return [{ host: null, name: SCRIPT_AUTHOR_NAME, sessions: 1, script: true }];
  const own = agent.kind === 'agent';
  const sessions: readonly { host: string | null; session?: string | null; name?: string | null }[] =
    participants && participants.length > 0 ? participants : [{ host: own ? (agent.host ?? null) : null, session: own ? (agent.session ?? null) : null, name: own ? (agent.name ?? lastAgent?.name) : null }];
  const groups: RowAgentGroup[] = [];
  for (const session of sessions) {
    const name = agentName(session.host);
    const label = labelOf(labels, session.session);
    const group = groups.find((g) => g.name === name);
    if (group) {
      group.sessions++;
      group.ids?.push(session.session ?? '');
      if (label) group.labels = [...(group.labels ?? []), label];
    } else groups.push({ host: session.host, mark: inboxMarkHost(session.host, undefined, session.name), name, sessions: 1, ...(session.session ? { session: session.session } : {}), ids: [session.session ?? ''], ...(label ? { labels: [label] } : {}) });
  }
  return groups;
}

/**
 * The groups a wide row draws as tiles, one per host, and how many sessions the "+N" stands for (0: none): every
 * session but the one each tile stands for, so a drawn host's second session is in the "+N".
 */
export function shownAgentGroups(groups: readonly RowAgentGroup[]): { shown: readonly RowAgentGroup[]; more: number } {
  const shown = groups.length <= ROW_AGENT_MARKS ? groups : groups.slice(0, ROW_AGENT_MARKS - 1);
  return { shown, more: groups.reduce((n, g) => n + g.sessions, 0) - shown.length };
}

/**
 * Every agent in words: "Claude Code, OpenCode and Codex", "2 Claude Code sessions". A named session says its
 * label (issue #2450): "Fix login redirect (Claude Code)", "3 Claude Code sessions (Fix login redirect, Docs pass,
 * 1 unnamed)"; each label cut in the middle past ROW_LABEL_MAX. No label: the words as they were.
 */
export function rowAgentWords(groups: readonly RowAgentGroup[], marks?: ReadonlyMap<string, string> | null): string {
  const words = groups.map((g) => {
    const said = groupWords(g);
    const state = marks ? groupState(g, marks) : null;
    return state ? `${said}, ${state}` : said;
  });
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * Its tile's status mark (agents/rexMark.tsx) in the words the mark's own tooltip says, when every session of the
 * group shows that same mark; else none (the tile shows its first session's).
 */
function groupState(g: RowAgentGroup, marks: ReadonlyMap<string, string>): string | null {
  const [first, ...rest] = g.ids ?? [];
  const key = first ? marks.get(first) : undefined;
  if (!key || rest.some((id) => marks.get(id) !== key)) return null;
  const mark = listedRexMark(marks, first);
  return mark ? rexMarkWords(mark) : null;
}

/**
 * The marks this row's sessions carry, from the list's (`useListRexMarks`), as one string: '' with none. The tiles
 * draw again only when it changes, so one agent's mark changing draws only its own rows' tiles.
 */
function rowMarksSaid(marks: ReadonlyMap<string, string> | null, { participants, agent, script }: RowAgentsProps): string {
  if (!marks || marks.size === 0 || script) return '';
  let said = '';
  const add = (id: string | null | undefined) => {
    const key = id ? marks.get(id) : undefined;
    if (key) said += `${said ? '\n' : ''}${id}\t${key}`;
  };
  if (participants && participants.length > 0) for (const p of participants) add(p.session);
  else if (agent.kind === 'agent') add(agent.session);
  return said;
}

const marksOf = (said: string): ReadonlyMap<string, string> | null => (said ? new Map(said.split('\n').map((line) => line.split('\t') as [string, string])) : null);

function groupWords(g: RowAgentGroup): string {
  const named = (g.labels ?? []).map((label) => shortLabel(label, ROW_LABEL_MAX));
  const plain = g.sessions < 2 ? g.name : g.host ? `${g.sessions} ${g.name} sessions` : `${g.sessions} agent sessions`;
  if (named.length === 0) return plain;
  if (g.sessions < 2) return `${named[0]} (${g.name})`;
  const unnamed = g.sessions - named.length;
  return `${plain} (${[...named, ...(unnamed > 0 ? [`${unnamed} unnamed`] : [])].join(', ')})`;
}

/**
 * A wide row's tiles and "+N", one image named by every agent. `tip`: the words in a tooltip too (not on a phone,
 * where a hover is a first tap).
 */
type RowAgentsProps = {
  participants: readonly InboxParticipant[] | undefined;
  agent: RowAgent;
  tip?: boolean;
  script?: RowScript;
  lastAgent?: InboxListRow['last_agent'];
  /** Its row's badge card shows on keyboard focus (RowBadge.tsx), so the tiles' tooltip does not. */
  card?: boolean;
  /** The linked computer the row is from (`row.machine`); absent: this one. */
  machine?: string | null;
  project?: string | null;
};
type ListedProps = RowAgentsProps & { labels: SessionLabels; said: string; places: AgentPlaces | null };

/**
 * In a list's rows the labels and status marks are the list's, read once for every row (RowSlot.tsx `RowSlotNames`,
 * agents/rexMark.tsx `ListRexMarksScope`): a store subscription in each of the ~2,200 rows a large Inbox mounts was
 * four closures and a listener per row. The tiles draw again only when their own sessions' marks change.
 */
export function RowAgents(props: RowAgentsProps) {
  const labels = useListSessionLabels();
  const places = useContext(ListPlaces);
  const said = rowMarksSaid(useListRexMarks(), props);
  return labels ? <ListedRowAgents {...props} labels={labels} said={said} places={places} /> : <OwnRowAgents {...props} />;
}

const ListedRowAgents = memo(function ListedRowAgents({ labels, said, places, ...props }: ListedProps) {
  return drawRowAgents(props, labels, said, places);
});

/** Tiles drawn outside a list (a thread's header, a post's ending): they read the labels and marks themselves. */
function OwnRowAgents(props: RowAgentsProps) {
  return drawRowAgents(props, useSessionLabels(), rowMarksSaid(useRowRexMarks(), props), useAgentPlaces());
}

/**
 * The tiles' one tooltip, their marks included (no tile has one of its own): every agent in words, each tile's state
 * with it. With a status mark it also shows while the row has keyboard focus (`MarkedRowTip`), unless the row's badge
 * card does.
 */
function agentsTip(drawn: ReactElement<{ ref?: Ref<HTMLElement> }>, words: string, { tip = true, script, card = false, machine = null, project = null }: RowAgentsProps, said: string, groups: readonly RowAgentGroup[]) {
  if (!tip) return drawn;
  const content = script ? scriptTip(words, script) : <RowAgentCards groups={groups} machine={machine} project={project} />;
  if (said && !card) return <MarkedRowTip content={content}>{drawn}</MarkedRowTip>;
  return <RowTip content={content}>{drawn}</RowTip>;
}

function MarkedRowTip({ content, children }: { content: ReactNode; children: ReactElement<{ ref?: Ref<HTMLElement> }> }) {
  const ref = useRef<HTMLElement>(null);
  const open = useKeyboardOn(ref);
  return (
    <RowTip content={content} open={open || undefined}>
      {cloneElement(children, { ref })}
    </RowTip>
  );
}

function drawRowAgents(props: RowAgentsProps, labels: SessionLabels, said: string, places: AgentPlaces | null) {
  const { participants, agent, script, lastAgent } = props;
  const groups = rowAgentGroups(participants, agent, labels, !!script, lastAgent);
  const { shown, more } = shownAgentGroups(groups);
  const words = rowAgentWords(groups, marksOf(said));
  const marks = (
    <span className="ib-ags" role="img" aria-label={words + placesSaid(places, shown)} data-row-agents={groups.reduce((n, g) => n + g.sessions, 0)}>
      <span className="ib-atiles" aria-hidden="true">
        {shown.map((g) => (
          <span className="ib-atile" key={g.name} data-agent-host={g.host ?? ''}>
            <HostMark host={g.mark ?? g.host} agent={g.session} script={g.script} tip={false} />
          </span>
        ))}
      </span>
      {more > 0 && (
        <span className="ib-agplus" aria-hidden="true">
          +{more}
        </span>
      )}
    </span>
  );
  return agentsTip(marks, words, props, said, groups);
}

function RowAgentCards({ groups, machine, project }: { groups: readonly RowAgentGroup[]; machine: string | null; project: string | null }) {
  return <AgentCards who={groupsWho(groups, machine, project)} />;
}

/** Each session of the row's agents, first to join first, for their hover cards. */
export function groupsWho(groups: readonly RowAgentGroup[], machine: string | null, project: string | null): AgentWho[] {
  return groups.flatMap((g) => (g.ids?.length ? g.ids : [g.session ?? '']).map((id) => ({ host: g.host, app: g.mark ?? undefined, name: g.name, session: id || null, machine, project })));
}

/** A three-line or phone row draws at most two tiles; past that, a "+N" tile for the rest. */
export const ROW_AGENT_TILES = 2;

/**
 * The agents drawn as tiles, one per agent (`rowAgentGroups`: two sessions of one host, or two spellings of it,
 * are one tile), first to join first, and how many other agents the "+N" tile stands for (0: none). The run is
 * bounded, so many agents never push the project off its line, and a repeated host never hides a different one.
 */
export function rowAgentTiles(groups: readonly RowAgentGroup[]): { shown: readonly RowAgentGroup[]; more: number } {
  const shown = groups.slice(0, ROW_AGENT_TILES);
  return { shown, more: groups.length - shown.length };
}

/**
 * The three-line and phone rows' agents, drawn before the project (approval "inbox-list-row-v2", 2026-10-30): at most
 * two tiles, then a "+N" tile; one image named by every agent. `tip`: the words in a tooltip too (not on a phone,
 * where a hover is a first tap).
 */
export function RowAgentTiles(props: RowAgentsProps) {
  const labels = useListSessionLabels();
  const places = useContext(ListPlaces);
  const said = rowMarksSaid(useListRexMarks(), props);
  return labels ? <ListedRowAgentTiles {...props} labels={labels} said={said} places={places} /> : <OwnRowAgentTiles {...props} />;
}

const ListedRowAgentTiles = memo(function ListedRowAgentTiles({ labels, said, places, ...props }: ListedProps) {
  return drawRowAgentTiles(props, labels, said, places);
});

function OwnRowAgentTiles(props: RowAgentsProps) {
  return drawRowAgentTiles(props, useSessionLabels(), rowMarksSaid(useRowRexMarks(), props), useAgentPlaces());
}

function drawRowAgentTiles(props: RowAgentsProps, labels: SessionLabels, said: string, places: AgentPlaces | null) {
  const { participants, agent, script, lastAgent } = props;
  const groups = rowAgentGroups(participants, agent, labels, !!script, lastAgent);
  const words = rowAgentWords(groups, marksOf(said));
  const { shown, more } = rowAgentTiles(groups);
  const tiles = (
    <span className="ib-atiles" role="img" aria-label={words + placesSaid(places, shown)} data-row-agents={groups.reduce((n, g) => n + g.sessions, 0)}>
      {shown.map((g) => (
        <span className="ib-atile" key={g.name} aria-hidden="true" data-agent-host={g.host ?? ''}>
          <HostMark host={g.mark ?? g.host} agent={g.session} script={g.script} tip={false} />
        </span>
      ))}
      {more > 0 && (
        <span className="ib-atile ib-atmore" aria-hidden="true">
          +{more}
        </span>
      )}
    </span>
  );
  return agentsTip(tiles, words, props, said, groups);
}
