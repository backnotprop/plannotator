import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ContextMenu } from '@base-ui/react/context-menu';
import { Menu } from '@base-ui/react/menu';
import { inboxLaunchStops, type InboxAgent, type InboxListRow } from '@plannotator/core/inbox-types';
import { agentAsListed, agentIsNamed, useInboxAgents } from '../agentsList';
import { ProjectNameField } from '../components/ProjectRow';
import { Icon } from '../icons';
import { cloudEnvironmentGroups, cloudEnvironmentMachine } from '../cloud/cloudSessionGroups';
import { useCloudEnvironmentFolds } from '../cloud/cloudEnvironmentFolds';
import { awayLine, isAway, machineNotice, machineTakes, type MachinesModel } from '../machines';
import type { MachineView } from '../api';
import { MachineSidebarWord } from '../components/MachineUpdate';
import { Tip } from '../components/Tip';
import { AgentMark, type AgentMarkPicks } from './AgentMark';
import { GOGGLES_FRAME, GOGGLES_LENSES, GOGGLES_MOUTH } from './goggles';
import { agentPlaceOf } from './places';
import { agentFacts, agentHostName, agentRowName, agentsGroups, isCloudAgent, type AgentEntry } from './model';
import { showInRex, useRexShowNote } from '../data/actions/rexShow';
import { rexMarkWords, shownMarkOf } from './rexMark';
import { useAgentStatusOn } from './agentStatus';
import { agentsGroupKey, useAgentOrderHold, useHeldAgentOrder } from './heldOrder';
import { AGENT_NEW_MESSAGE_LABEL, agentTakesNewMessage } from './agentNewMessage';
import { useMachineFolds } from './machineFolds';
import { MachineFold } from './MachineFold';
import { postCloudMove, type CloudMoveAction } from '../data/actions/cloudMove';
import { CloudAccountMark } from '../cloud/accountMarks';
import { useCoordinatorListIds, useCoordinators } from '../coordinator/coordinatorStore';
import { useOlderLinkedAgents } from '../data/olderLinkedAgents';
import { similarNames, SimilarName, type NameParts } from '../similarNames';
import { sidebarAgents, workerSessions } from './sidebarAgents';

/**
 * The sidebar's Agents section (approval "inbox-agents-section", and the owner's rulings of 2026-11-09), in place
 * of Machines: a section like Projects, straight on the sidebar's ground with no panel behind it. Its heading is
 * "Agents" with the Plannotator goggles in the heading grey; while it is open the heading carries two buttons, +
 * (Add agent) and laptop-plus (Add machine); closed, it is the heading alone: no row, no
 * machine name, not even for the thread or the machine on show (the owner, 2026-11-09: "It's a human-controlled list";
 * unlike Pinned and Projects, which keep where you are). Only a press on its heading opens or closes it.
 * Under it the agents, each a 24 px animated mark (motion.ts) and its name; the mark is a button of its own over the
 * row's (AgentMark.tsx: a click or a rest of the pointer opens its face picker). A machine that has no agent shows nothing.
 * While agents show from more than one machine, each machine's name is a small quiet grey caption above its agents
 * (still the machine's filter, as its Machines row was) and the agents line up with Projects when shown. With one machine there is
 * no caption, only the agents, in the server's fixed order (inbox-agents-list.ts). No counts and no state marks, but
 * for an agent started in Rex its pane's status mark on its icon (rexMark.tsx; the owner changed the 2026-11-09
 * ruling for these on 2026-11-17); no lines; roomier gaps between machines. A click on an
 * agent filters the list to its threads, as a machine's caption does, and opens none of them; a second click shows
 * everything again. An agent with no thread in the window has nothing to filter: a click messages it (New message).
 * Its hover card says where and when it started, and its project.
 *
 * Its menu is a project row's (ProjectRow.tsx): ⋯ on hover, keyboard focus and while open (always on a phone, where
 * the menu is a sheet), and the same menu on a right-click. New message… first, for an agent To takes
 * (agentNewMessage.ts): New message with the agent in To. Rename… turns the row into the project rename field; an
 * empty name, like Reset name, goes back to the agent's own name (agents/agentNames.ts).
 *
 * Its data is the list's `agents` (agentsList.ts): drawing the section is what makes the window read the list again
 * on `event: deliveries` with `agents`.
 */
export interface AgentsSectionProps {
  machines: MachinesModel;
  /** The rows the window has (every section), where an agent's threads are found. */
  rows: readonly InboxListRow[];
  /** The machine the list shows (a caption's filter), or null. */
  machineId: string | null;
  /** The agent the list shows (its filter): its row carries the selection fill. */
  agentId: string | null;
  page: string;
  closed: boolean;
  onToggle: () => void;
  labelId: string;
  bodyId: string;
  /** The section header (shared with Pinned and Projects), drawn with the goggles. */
  header: (icon: ReactNode, waitingCount: number) => ReactNode;
  onMachine?: (machineId: string) => void;
  onMachineUpdate?: (machineId: string) => void;
  /** Show one agent's threads (`#agent=<id>`); null: everything again. */
  onAgentFilter: (agentId: string | null) => void;
  /** A live agent with no thread in the window, and the menu's New message…: New message to it. */
  onMessageAgent: (session: string, opener: HTMLElement) => void;
  /**
   * The menu's New message… (`onMessageAgent`), on an agent To takes (agentNewMessage.ts). `linked`: To lists linked
   * machines' agents (launch is on here). Absent: not offered.
   */
  newMessage?: { linked: boolean };
  /** Add agent: New message with a new session chosen. */
  onAddAgent: (opener: HTMLElement) => void;
  /** Add machine: Settings → Machines, where a machine is linked. Absent on an Inbox that cannot link. */
  onAddMachine?: () => void;
  /** Wraps a navigation (closes the phone sheet first). */
  pick: (go: () => void) => () => void;
  /** A phone: ⋯ always shown, the menu a sheet from the bottom edge, no right-click. */
  phone?: boolean;
  /**
   * Rename… and Reset name: a name for the agent, or null for its own again (`own`: the name it then shows). Resolves
   * true once the name is kept. Absent: no menu.
   */
  onRename?: (agent: InboxAgent, name: string | null, own: string) => Promise<boolean>;
  /**
   * Stop and Delete … session… on an agent the Inbox launched, here or on a linked machine (`machine`: its id, null
   * for this Inbox's). Absent: not offered.
   */
  onStop?: (agent: InboxAgent, machine: string | null) => void;
  onDelete?: (agent: InboxAgent, machine: string | null) => void;
  /**
   * Show in Rex: Rex's app goes to the pane the agent lives in, here or on a linked machine (`machine`: its id, null
   * for this Inbox's). Offered on an agent whose place says so (`place.show`: a Rex app that can go there is attached
   * to that agent's Rex and has not failed a Show since). Absent: `showInRex` (the Inbox's own).
   */
  onShowInRex?: (agent: InboxAgent, machine: string | null) => void;
  /** Says a line in the window's live region (the rename field's refusals). */
  announce?: (text: string) => void;
  /** false: the onboarding tour's sidebar, whose machine folds are its own and not kept (machineFolds.ts). */
  rememberFolds?: boolean;
}

/** The Plannotator goggles, one shape in the current colour (the heading's grey), for both themes. */
export function GogglesMark() {
  return (
    <svg className="ib-ic ib-agents-mk" viewBox="142 141.6 740 740" aria-hidden="true" focusable="false">
      <g transform="scale(0.5)">
        <path fillRule="evenodd" d={GOGGLES_FRAME} />
      </g>
      {[...GOGGLES_LENSES, GOGGLES_MOUTH].map(([x, y, width, height]) => (
        <rect key={x} x={x} y={y} width={width} height={height} />
      ))}
    </svg>
  );
}

/** Lucide's laptop with a plus on its screen, drawn like the window's other icons (24-unit grid, current colour). */
function LaptopPlus() {
  return (
    <svg className="ib-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon="laptopPlus">
      <path d="M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2 20h20M12 7.5v5M9.5 10h5" />
    </svg>
  );
}

function AgentTip({ entry, machine }: { entry: AgentEntry; machine: MachineView | null }) {
  const facts = agentFacts(entry, machine);
  return (
    <span className="ib-agtip" data-agent-tip="">
      <bdi className="ib-agtip-t">{facts.title}</bdi>
      <span className="ib-agtip-s">{facts.sub}</span>
      <span className="ib-agtip-st">{facts.state}</span>
      {facts.rows.length > 0 && (
        <span className="ib-agtip-dl">
          {facts.rows.map(([key, value]) => (
            <span key={key} className="ib-agtip-r">
              <span className="ib-agtip-k">{key}</span>
              <bdi className="ib-agtip-v">{value}</bdi>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** What a press on a row does: filter the list to its threads, New message to its live agent, or nothing (an agent gone quiet with no thread). */
type AgentOpens = 'filter' | 'message' | 'none';

/**
 * One agent's row. Drawn again only when what it shows changed (its agent as the list read it, its name, its thread,
 * its machine, the selection): the window draws on every read and keystroke, and a full section is 40 rows a machine.
 */
const AgentRow = memo(
  function AgentRow(props: {
    entry: AgentEntry;
    parts?: NameParts;
    machine: MachineView | null;
    on: boolean;
    away: boolean;
    opens: AgentOpens;
    onOpen: (entry: AgentEntry, opener: HTMLElement) => void;
    phone: boolean;
    onNewMessage?: (entry: AgentEntry, opener: HTMLElement) => void;
    onRename?: (entry: AgentEntry, name: string | null) => Promise<boolean>;
    onStop?: (entry: AgentEntry) => void;
    onDelete?: (entry: AgentEntry) => void;
    onShowInRex?: (entry: AgentEntry) => void;
    /** Move to boat, Cancel move and Bring back, on a Claude Code or Codex agent of a machine with boat linked. */
    onCloudMove?: (entry: AgentEntry, action: CloudMoveAction) => void;
    announce?: (text: string) => void;
    picks: AgentMarkPicks;
  }) {
    const { entry, machine, on, away } = props;
    // Its icon's mark, spoken with its name (the mark's own label is not always reached).
    const mark = shownMarkOf(entry.agent, useAgentStatusOn());
    const [menuOpen, setMenuOpen] = useState(false);
    const [contextOpen, setContextOpen] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const more = useRef<HTMLButtonElement>(null);
    // Rename… picked: the closing menu leaves focus to the field. The field closed: ⋯ takes it.
    const toField = useRef(false);
    // New message… picked: the closing menu leaves focus to the message box.
    const toCompose = useRef(false);
    const backToMore = useRef(false);
    const [portal, setPortal] = useState<HTMLElement | null>(null);
    useLayoutEffect(() => setPortal(more.current?.closest<HTMLElement>('.pn-inbox') ?? null), [renaming]);
    useEffect(() => {
      if (renaming || !backToMore.current) return;
      backToMore.current = false;
      more.current?.focus();
    }, [renaming]);
    const onRename = props.onRename;
    const named = agentIsNamed(entry.agent);
    // Stop and Delete as the launch's thread offers them (Thread.tsx `launchMenu`), for an agent the Inbox launched.
    const launch = entry.agent.launch;
    const onStop = launch && props.onStop && inboxLaunchStops(launch.started === true, launch.run ?? null, launch.rex === true, launch.t3 === true || launch.orca === true, launch.turn_error === true) ? props.onStop : undefined;
    // A session the Inbox only resumed (`adopted`) is not one it started: no Delete, as for an agent it did not launch.
    const onDelete = launch && !launch.adopted ? props.onDelete : undefined;
    // Show in Rex only where it works now (the list said so for this window): never a dead item.
    const onShowInRex = entry.agent.place?.show === true && !props.phone ? props.onShowInRex : undefined;
    const onNewMessage = props.onNewMessage;
    const moved = entry.agent.moved;
    const cloudMove: { action: CloudMoveAction; label: string } | null = !props.onCloudMove
      ? null
      : moved?.state === 'there'
        ? { action: 'bring-back', label: `Bring back to ${moved.home}` }
        : moved?.state === 'moving'
          ? { action: 'move-cancel', label: 'Cancel move' }
          : !moved || moved.state === 'failed'
            ? { action: 'move', label: 'Move to boat' }
            : null;
    const hasMenu = !!(onNewMessage || onRename || onStop || onDelete || onShowInRex || cloudMove);
    const launchName = agentHostName(entry.agent.host, entry.agent.runtime);
    const row = (children: ReactNode) => (
      <div
        className="ib-sbagent"
        data-sidebar-agent={entry.agent.id}
        data-agent-state={entry.agent.state}
        data-menu={menuOpen || contextOpen ? '' : undefined}
        data-renaming={renaming ? '' : undefined}
        data-agent-named={named ? '' : undefined}
      >
        {children}
      </div>
    );
    const doneRenaming = (refocus: boolean) => {
      toField.current = false;
      backToMore.current = refocus;
      setRenaming(false);
    };
    if (renaming && onRename) {
      return row(
        <ProjectNameField
          name={entry.name}
          folder={agentRowName(agentAsListed(entry.agent))}
          label="Agent name"
          emptyResets
          announce={props.announce}
          others={[]}
          onCancel={doneRenaming}
          onSave={async (name) => {
            // Empty on an agent with no given name: nothing to save.
            const saved = name === '' && !named ? true : await onRename(entry, name === '' ? null : name);
            if (saved) doneRenaming(true);
            return saved;
          }}
        />,
      );
    }
    const act = (action: 'message' | 'rename' | 'reset' | 'stop' | 'delete' | 'rex' | 'cloud') => {
      setMenuOpen(false);
      setContextOpen(false);
      if (action === 'cloud') return cloudMove && props.onCloudMove?.(entry, cloudMove.action);
      if (action === 'message') {
        toCompose.current = true;
        // Compose closed: focus back to the row's ⋯, where the menu would have left it.
        return onNewMessage?.(entry, more.current ?? document.body);
      }
      if (action === 'rename') {
        toField.current = true;
        setRenaming(true);
        return;
      }
      if (action === 'rex') return onShowInRex?.(entry);
      if (action === 'stop') return onStop?.(entry);
      if (action === 'delete') return onDelete?.(entry);
      void onRename?.(entry, null);
    };
    const items = (
      <>
        {/* The popup is named by the agent already (aria-label): the title is for the eye only. */}
        <div className="ib-pm-title" dir="auto" aria-hidden="true">
          {entry.name}
        </div>
        {onNewMessage && (
          <Menu.Item className="ib-pmi" label={AGENT_NEW_MESSAGE_LABEL} onClick={() => act('message')} data-agent-action="message">
            <Icon name="compose" size={15} />
            {AGENT_NEW_MESSAGE_LABEL}
          </Menu.Item>
        )}
        {onRename && (
          <Menu.Item className="ib-pmi" label="Rename…" onClick={() => act('rename')} data-agent-action="rename">
            <Icon name="pen" size={15} />
            Rename…
          </Menu.Item>
        )}
        {onRename && named && (
          <Menu.Item className="ib-pmi" label="Reset name" onClick={() => act('reset')} data-agent-action="reset">
            <Icon name="replay" size={15} />
            Reset name
          </Menu.Item>
        )}
        {onShowInRex && (
          <Menu.Item className="ib-pmi" label="Show in Rex" onClick={() => act('rex')} data-agent-action="rex">
            <Icon name="terminal" size={15} />
            Show in Rex
          </Menu.Item>
        )}
        {(onNewMessage || onRename || onShowInRex) && cloudMove && <Menu.Separator className="ib-pm-sep" />}
        {cloudMove && (
          <Menu.Item className="ib-pmi" label={cloudMove.label} onClick={() => act('cloud')} data-agent-action={cloudMove.action}>
            {cloudMove.action === 'bring-back' ? <Icon name="laptop" size={15} /> : cloudMove.action === 'move' ? <span className="ib-pmi-mark"><CloudAccountMark provider="boat" /></span> : <Icon name="x" size={15} />}
            {cloudMove.label}
          </Menu.Item>
        )}
        {(onNewMessage || onRename || onShowInRex || cloudMove) && (onStop || onDelete) && <Menu.Separator className="ib-pm-sep" />}
        {onStop && (
          <Menu.Item className="ib-pmi" label={`Stop ${launchName}`} onClick={() => act('stop')} data-agent-action="stop">
            <Icon name="xCircle" size={15} />
            Stop {launchName}
          </Menu.Item>
        )}
        {onDelete && (
          <Menu.Item className="ib-pmi" label={`Delete ${launchName} session…`} onClick={() => act('delete')} data-agent-action="delete">
            <Icon name="x" size={15} />
            Delete {launchName} session…
          </Menu.Item>
        )}
      </>
    );
    // A menu opening again starts with focus going back to ⋯ (or the field) as before.
    const opened = (open: boolean) => {
      if (open) toCompose.current = false;
    };
    const content = (
      <>
        <Tip content={<AgentTip entry={entry} machine={machine} />} side="right" align="start">
          <button
            type="button"
            className={`ib-proj${on ? ' ib-on' : ''}${away ? ' ib-proj-quiet' : ''}`}
            // A filter that a second press takes off: pressed while the list shows its threads.
            aria-pressed={props.opens === 'filter' || on ? on : undefined}
            aria-haspopup={props.opens === 'message' && !on ? 'dialog' : undefined}
            onClick={(event) => props.onOpen(entry, event.currentTarget)}
            data-agent-open={props.opens}
          >
            {/* The mark's place: the mark is its own button over it (AgentMark: its picker). */}
            <span className="am-slot" aria-hidden="true" />
            <span className="ib-name" dir="auto">
              <SimilarName name={entry.name} parts={props.parts} />
            </span>
            <span className="ib-sr">
              , {agentHostName(entry.agent.host, entry.agent.runtime)}
              {entry.agent.place ? `, in ${entry.agent.place.line.replace(' · ', ', ').replace(' / ', ', ')}` : ''}
              {mark ? `, ${rexMarkWords(mark)}` : ''}
            </span>
          </button>
        </Tip>
        <AgentMark id={entry.agent.id} host={entry.agent.host} name={entry.name} agent={entry.agent} picks={props.picks} statusMarks place={agentPlaceOf(entry.agent)} />
        {hasMenu && (
          <Menu.Root
            open={menuOpen}
            onOpenChange={(open) => {
              opened(open);
              setMenuOpen(open);
            }}
            modal={false}
          >
            <Menu.Trigger ref={more} className="ib-pmore" aria-label={`${entry.name} options`} data-agent-more={entry.agent.id}>
              <Icon name="dots" size={16} />
            </Menu.Trigger>
            <Menu.Portal container={portal ?? undefined}>
              {props.phone && <Menu.Backdrop className="ib-pm-scrim" />}
              <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={props.phone ? '' : undefined}>
                <Menu.Popup className="ib-pm" aria-label={entry.name} data-agent-menu={entry.agent.id} finalFocus={() => !toField.current && !toCompose.current}>
                  {items}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
      </>
    );
    if (props.phone || !hasMenu) return row(content);
    return (
      <ContextMenu.Root
        onOpenChange={(open) => {
          opened(open);
          setContextOpen(open);
        }}
      >
        <ContextMenu.Trigger render={row(content)} />
        <ContextMenu.Portal container={portal ?? undefined}>
          <ContextMenu.Positioner className="ib-pm-pos">
            {/* Focus goes back to the row's ⋯, never the page (the field takes it after Rename…). */}
            <ContextMenu.Popup className="ib-pm" aria-label={entry.name} data-agent-menu={entry.agent.id} finalFocus={() => (toField.current || toCompose.current ? false : more.current)}>
              {items}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );
  },
  (a, b) =>
    a.entry.agent === b.entry.agent &&
    a.entry.name === b.entry.name &&
    a.parts?.start === b.parts?.start && a.parts?.project === b.parts?.project &&
    a.entry.machine === b.entry.machine &&
    a.entry.thread?.id === b.entry.thread?.id &&
    a.entry.thread?.subject === b.entry.thread?.subject &&
    a.machine === b.machine &&
    a.on === b.on &&
    a.away === b.away &&
    a.opens === b.opens &&
    a.onOpen === b.onOpen &&
    a.phone === b.phone &&
    a.onNewMessage === b.onNewMessage &&
    a.onRename === b.onRename &&
    a.onStop === b.onStop &&
    a.onDelete === b.onDelete &&
    a.onShowInRex === b.onShowInRex &&
    a.announce === b.announce &&
    a.picks === b.picks,
);

/** A failed Show in Rex: one quiet line under the agent's row, for a short while (rexShow.ts). */
function RexShowNote({ session }: { session: string }) {
  const text = useRexShowNote(session);
  return text ? (
    <div className="ib-side-empty ib-agents-empty" data-agent-rex-note="">
      {text}
    </div>
  ) : null;
}

function CloudGroupRows({ entries, machines, drawRow }: { entries: readonly AgentEntry[]; machines: MachinesModel; drawRow: (entry: AgentEntry) => ReactNode }) {
  const { environments, others } = cloudEnvironmentGroups(entries);
  const machineName = (id: string) => machines.all.find((view) => view.id === id)?.name ?? null;
  const folds = useCloudEnvironmentFolds();
  return (
    <>
      {environments.map((env) => {
        const open = !folds.closed(env.id);
        const machine = cloudEnvironmentMachine(env, environments, machines.self, machineName);
        return (
          <div key={`${env.machine ?? ''}/${env.id}`} className="ib-cloudenv" data-cloud-env={env.id} data-closed={open ? undefined : ''}>
            <Tip content={machine ? `${env.name} · ${machine}` : null} side="right">
              <button type="button" className="ib-proj ib-cloudenv-head" aria-expanded={open} onClick={() => folds.toggle(env.id)}>
                <span className="ib-cloudenv-chev" aria-hidden="true">
                  <Icon name="chevR" size={12} />
                </span>
                <span className="ib-cloudenv-t">
                  <span className="ib-name" dir="auto">
                    {env.name}
                  </span>
                  {machine && (
                    <span className="ib-cloudenv-m" dir="auto">
                      <span className="ib-sr">, on </span>
                      {machine}
                    </span>
                  )}
                </span>
                <span className="ib-cloudenv-n" aria-label={`${env.count} sessions`}>
                  {env.count}
                </span>
              </button>
            </Tip>
            {open &&
              env.repos.map((group) => (
                <div key={group.repo ?? ''} className="ib-cloudrepo" role="group" aria-label={group.repo ?? undefined}>
                  {group.repo && (
                    <div className="ib-cloudrepo-cap" dir="auto">
                      {group.repo}
                    </div>
                  )}
                  {group.entries.map(({ entry, name }) => drawRow(name === entry.name ? entry : { ...entry, name }))}
                </div>
              ))}
          </div>
        );
      })}
      {others.map(drawRow)}
    </>
  );
}

export function AgentsSection(props: AgentsSectionProps) {
  const read = useInboxAgents();
  const { live } = useCoordinators();
  const held = useCoordinatorListIds();
  const self = props.machines.self;
  // Index threads independently of agent polls and coordinator status changes.
  const index = useMemo(() => workerSessions(props.rows, held, self), [props.rows, held, self]);
  const visible = useMemo(() => sidebarAgents(read, live, index, self), [read, live, index, self]);
  const extra = useOlderLinkedAgents(read, visible, self);
  const groupsRead = useMemo(() => extra ? sidebarAgents(read, live, index, self, extra) : visible, [read, live, index, self, extra, visible]);
  const statusOn = useAgentStatusOn();
  // The pointer on the list holds its order (heldOrder.ts): no row moves under a click.
  const { hold, ...holdHandlers } = useAgentOrderHold();
  const sorted = useMemo(() => agentsGroups(groupsRead, props.machines, props.rows, statusOn), [groupsRead, props.machines, props.rows, statusOn]);
  const groups = useHeldAgentOrder(sorted, hold);
  const nameParts = useMemo(() => similarNames(sorted.flatMap(group =>
    group.agents.map(({ name, agent }) => ({ id: agent.id, name, project: agent.project?.name })))), [sorted]);
  // A cloud environment's rows show a shorter name (CloudGroupRows), which the parts' offsets don't index.
  const listedNames = useMemo(() => new Map(sorted.flatMap(group => group.agents.map(({ name, agent }) => [agent.id, name] as const))), [sorted]);
  // A machine with no agent shows nothing, and a machine's name shows only while agents show from more than one
  // machine (the owner, 2026-11-09): with one, the agents alone. Cloud agents are not a machine's: their group's
  // caption shows whenever they do.
  const filled = groups.filter((group) => group.agents.length > 0);
  const waitingCount = statusOn ? filled.reduce((count, group) => count + group.agents.filter((entry) => entry.agent.status_mark?.state === 'blocked').length, 0) : 0;
  const captions = filled.filter((group) => group.machine !== null).length > 1;
  // Each machine's agents fold under its caption (machineFolds.ts), so there is a fold only where there is a caption.
  // Folded, nothing is drawn under the caption, whatever agent or thread is open, as a closed Agents.
  const folds = useMachineFolds(props.rememberFolds !== false);
  const empty = filled.length === 0;
  const machineOn = (id: string) => props.page === 'inbox' && props.machineId === id;
  const agentOn = (entry: AgentEntry) => props.page === 'inbox' && props.agentId === entry.agent.id;
  // A launch not yet joined by its agent has no session to write to, only its thread.
  const canMessage = (entry: AgentEntry) => entry.agent.live && !entry.agent.session.startsWith('launch:');
  // Its filter on: the click takes it off. Else it filters the list to its threads, and opens none of them; with no
  // thread in the window there is nothing to filter, and a live agent gets New message.
  const open = (entry: AgentEntry, opener: HTMLElement) => {
    if (agentOn(entry)) return props.pick(() => props.onAgentFilter(null))();
    if (entry.thread) return props.pick(() => props.onAgentFilter(entry.agent.id))();
    if (canMessage(entry)) return props.pick(() => props.onMessageAgent(entry.agent.session, opener))();
  };
  // One function for every row, for as long as the section lasts: a row is not drawn again for a new closure.
  const openNow = useRef(open);
  openNow.current = open;
  const onOpen = useCallback((entry: AgentEntry, opener: HTMLElement) => openNow.current(entry, opener), []);
  // New message… on the menu: the click's New message, for any agent To takes (on a phone the sheet closes first).
  const messageNow = useRef({ message: props.onMessageAgent, pick: props.pick });
  messageNow.current = { message: props.onMessageAgent, pick: props.pick };
  const onNewMessage = useCallback((entry: AgentEntry, opener: HTMLElement) => messageNow.current.pick(() => messageNow.current.message(entry.agent.session, opener))(), []);
  // One callback for every row, as `onOpen`. `own`: the row's name without the given one.
  const renameNow = useRef(props.onRename);
  renameNow.current = props.onRename;
  const canRename = props.onRename !== undefined;
  const onRename = useMemo(
    () => (canRename ? (entry: AgentEntry, name: string | null) => renameNow.current?.(entry.agent, name, agentRowName(agentAsListed(entry.agent))) ?? Promise.resolve(false) : undefined),
    [canRename],
  );
  const stopNow = useRef(props.onStop);
  stopNow.current = props.onStop;
  const deleteNow = useRef(props.onDelete);
  deleteNow.current = props.onDelete;
  const canStop = props.onStop !== undefined;
  const canDelete = props.onDelete !== undefined;
  // Move to boat (inbox-cloud-move.ts): a Claude Code or Codex agent with a thread, on a machine whose boat is linked.
  const movable = (entry: AgentEntry) => {
    if (entry.agent.moved) return entry.agent.moved.state !== 'back';
    const own = groupsRead?.find((g) => (g.machine ?? props.machines.self) === (entry.machine ?? props.machines.self));
    return own?.boat === true && !entry.agent.boat && !!entry.thread && (entry.agent.host === 'claude-code' || entry.agent.host === 'codex') && !isCloudAgent(entry.agent);
  };
  const onCloudMove = useCallback((entry: AgentEntry, action: CloudMoveAction) => {
    const machine = entry.machine === props.machines.self ? null : entry.machine;
    postCloudMove(entry.agent.session, machine, action, action === 'move' ? entry.thread?.id : undefined).catch((err: unknown) => props.announce?.(err instanceof Error ? err.message : String(err)));
  }, [props.machines.self, props.announce]);
  const onStop = useMemo(() => (canStop ? (entry: AgentEntry) => stopNow.current?.(entry.agent, entry.machine === props.machines.self ? null : entry.machine) : undefined), [canStop, props.machines.self]);
  const onDelete = useMemo(() => (canDelete ? (entry: AgentEntry) => deleteNow.current?.(entry.agent, entry.machine === props.machines.self ? null : entry.machine) : undefined), [canDelete, props.machines.self]);
  const rexNow = useRef(props.onShowInRex);
  rexNow.current = props.onShowInRex;
  const announceNow = useRef(props.announce);
  announceNow.current = props.announce;
  // Offered only where the list says (`place.show`). A linked machine's agent: asked of that machine's Inbox, whose
  // Rex holds the pane, through the machine link.
  const onShowInRex = useMemo(
    () => (entry: AgentEntry) => {
      const machine = entry.machine === null || entry.machine === props.machines.self ? null : entry.machine;
      if (rexNow.current) rexNow.current(entry.agent, machine);
      else showInRex(entry.agent.session, announceNow.current, machine);
    },
    [props.machines.self],
  );
  return (
    // A section like Projects, straight on the sidebar's ground (the owner, 2026-11-09: "I like it without
    // background"). Its heading carries Add machine, then Add agent (above Tags' New tag); closed, nothing under it.
    <div className="ib-agentsec" data-agents-surface="" data-closed={props.closed ? '' : undefined} {...holdHandlers}>
      <div className="ib-secrow" data-agents-head="" data-one-add={props.onAddMachine ? undefined : ""}>
        {props.header(<GogglesMark />, waitingCount)}
        {props.onAddMachine && (
          <Tip content="Add machine">
            <button type="button" className="ib-proj-sort ib-agents-add" aria-label="Add machine" data-agents-add="machine" onClick={props.pick(() => props.onAddMachine?.())}>
              <LaptopPlus />
            </button>
          </Tip>
        )}
        <Tip content="Add agent">
          <button type="button" className="ib-proj-sort ib-agents-add" aria-label="Add agent" aria-haspopup="dialog" data-agents-add="agent" onClick={(event) => props.pick(() => props.onAddAgent(event.currentTarget))()}>
            <Icon name="plus" />
          </button>
        </Tip>
      </div>
      <div className="ib-agents-body" id={props.bodyId} role="group" aria-labelledby={props.labelId} data-agents-section="" data-flat={captions ? undefined : ''} data-closed={props.closed ? '' : undefined}>
        {empty && !props.closed && <div className="ib-side-empty ib-agents-empty">Agents show here while they run.</div>}
        {/* Closed, nothing is drawn under the heading, whatever thread or machine is open (unlike Pinned and Projects). */}
        {(props.closed ? [] : filled).map((group) => {
          const machine = group.machine;
          const rows = group.agents;
          const captionOn = captions && !!machine && machineOn(machine.id);
          const notice = machine && props.onMachineUpdate ? machineNotice(machine) : null;
          // Each row as its machine has it: the group's, else (the cloud agents') the machine it is paired to.
          const rowMachine = (entry: AgentEntry) => (group.cloud ? (props.machines.all.find((view) => view.id === entry.machine) ?? null) : machine);
          const drawRow = (entry: AgentEntry) => {
                const machine = rowMachine(entry);
                const away = machine ? isAway(machine) : false;
                // A face and a given name live on the agent's own machine (inbox-linked-marks): a linked machine's agents
                // offer them only once its list says it takes them, and never an uploaded picture, which stays here.
                const linked = machine && !machine.self ? { machine: machine.id } : null;
                const names = !linked || machineTakes(linked, props.machines, 'agent-name');
                const picks: AgentMarkPicks = !linked ? 'all' : machineTakes(linked, props.machines, 'agent-face') ? 'shared' : 'none';
                return [
                  <AgentRow
                    key={entry.agent.id}
                    entry={entry}
                    parts={listedNames.get(entry.agent.id) === entry.name ? nameParts.get(entry.agent.id) : undefined}
                    machine={machine}
                    on={agentOn(entry)}
                    away={away}
                    opens={entry.thread ? 'filter' : canMessage(entry) ? 'message' : 'none'}
                    onOpen={onOpen}
                    phone={props.phone === true}
                    onNewMessage={props.newMessage && agentTakesNewMessage(entry.agent, machine, props.newMessage.linked) ? onNewMessage : undefined}
                    onRename={names ? onRename : undefined}
                    onStop={onStop}
                    onDelete={onDelete}
                    onShowInRex={linked && away ? undefined : onShowInRex}
                    onCloudMove={!away && movable(entry) && (!linked || machineTakes(linked, props.machines, 'cloud-move')) ? onCloudMove : undefined}
                    picks={picks}
                    announce={props.announce}
                  />,
                  <RexShowNote key={`${entry.agent.id}:rex`} session={entry.agent.session} />,
                ];
          };
          // A machine's fold, and the cloud agents' (key `cloud`): the same fold, kept the same way.
          const foldKey = agentsGroupKey(group);
          const foldable = group.cloud === true || (captions && !!machine);
          const folded = foldable && folds.folded(foldKey);
          const rowsId = `${props.bodyId}-${foldKey}`;
          return (
            <div key={foldKey} className="ib-agents-group" data-agents-machine={machine?.id ?? ''} data-agents-cloud={group.cloud ? '' : undefined}>
              {/* Cloud agents: their own caption whenever they show, plain words (no machine to filter by), with a fold. */}
              {group.cloud && (
                <div className="ib-mside ib-agents-cap" data-folds="">
                  <div className="ib-proj ib-proj-quiet">
                    <span className="ib-name">Cloud agents</span>
                  </div>
                  <MachineFold foldKey={foldKey} label="Cloud agents" open={!folded} count={rows.length} controls={rowsId} onToggle={() => folds.toggle(foldKey)} />
                </div>
              )}
              {machine && captions && (
                <div className="ib-mside ib-agents-cap" data-machine-notice={notice?.kind ?? undefined} data-folds="">
                  <Tip content={machine.self ? 'This machine' : (awayLine(machine) ?? machine.name)} side="right">
                    <button
                      type="button"
                      className={`ib-proj ib-proj-quiet${captionOn ? ' ib-on' : ''}`}
                      onClick={props.pick(() => props.onMachine?.(machine.id))}
                      aria-current={captionOn ? 'page' : undefined}
                      data-machine={machine.id}
                      data-away={isAway(machine) ? '' : undefined}
                    >
                      <span className="ib-name" dir="auto">
                        {machine.name}
                      </span>
                      {isAway(machine) && <span className="ib-sr">, {awayLine(machine)}</span>}
                    </button>
                  </Tip>
                  {notice && <MachineSidebarWord notice={notice} name={machine.name} onPress={props.pick(() => props.onMachineUpdate?.(machine.id))} />}
                  {/* Folding is not navigation: the phone sheet stays open, as for a section's heading. */}
                  <MachineFold foldKey={foldKey} label={`Agents on ${machine.name}`} open={!folded} count={rows.length} controls={rowsId} onToggle={() => folds.toggle(foldKey)} />
                </div>
              )}
              <div className="ib-agents-rows" id={foldable ? rowsId : undefined} data-folded={folded ? '' : undefined}>
                {folded ? null : group.cloud ? <CloudGroupRows entries={rows} machines={props.machines} drawRow={drawRow} /> : rows.map(drawRow)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
