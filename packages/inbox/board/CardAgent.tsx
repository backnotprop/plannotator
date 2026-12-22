import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { inboxAgentName, inboxMarksHave, isInboxCardSentWaiting, type InboxCardRoute, type InboxCardWire, type InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxLaunchChoice } from '@plannotator/core/inbox-launch-choice';
import { InboxApiError, InboxHeldError, inboxApi, type ComposeSessionsModel, type MachineView } from '../api';
import { useInboxAgentsWho } from '../agentsList';
import { DeliveryTick } from '../components/DeliveryTick';
import { isTextCut, Tip } from '../components/Tip';
import { FolderMenu } from '../compose/FolderMenu';
import { heldStartOf, useHeldReads, useHeldStarts } from '../compose/heldStart';
import { linkedToMachines } from '../compose/linkedToMachines';
import { composeGroups, folderProject, hostLabel, launchGroups, projectWithAgent, SCRATCH_PICK, scratchProject, startStatusLine, type ComposeStart, type ComposeTarget, type MachineLaunchProject } from '../compose/model';
import { PhoneToSheet } from '../compose/PhoneToSheet';
import { apartTails } from '../compose/sessionApart';
import { isCloudTarget, useSessionNames } from '../compose/sessionNames';
import { HERE, toStartKey, type ToMachine } from '../compose/toMachines';
import { toNamedWords, toStartWords } from '../compose/toName';
import { ToPicker } from '../compose/ToPicker';
import { TrustDetails } from '../compose/TrustDetails';
import { useComposeSessions } from '../compose/useComposeSessions';
import { useLaunchChoice } from '../compose/useLaunchChoice';
import { useLinkedTarget } from '../compose/useLinkedTarget';
import { useMachineLaunches } from '../compose/useMachineLaunches';
import { tildePath } from '../format';
import { AuthorMark, HostMark, Icon } from '../icons';
import { rowDeliveryKnown, rowDeliveryLine } from '../rowDelivery';
import { newUuid } from '../uuid';
import { cardAgentOf, routeTo, type CardAgent } from './cardRoute';
import { farMachine } from './farCards';
import { startCard } from './startCard';
import type { agentState } from './model';

export const NOBODY = 'No agent is running';

export interface CardAgentInput {
  card: InboxCardWire;
  /** Start shows: not begun, and not sent (or sent and not delivered). */
  waits: boolean;
  /** This computer's running agents, and what it can start. */
  sessions: ComposeSessionsModel | null;
  /** This computer first, then the linked ones; empty while none is linked. */
  machines: readonly MachineView[];
  projectRoot: string | null;
  lastSent: string | null;
  home: string | null;
  phone: boolean;
  tagName: () => string | null;
  thread: (session: string) => string | null;
  onChanged: (card: InboxCardWire) => void;
  onSent: (session: string) => void;
  /** The earlier message could not be taken back. */
  onTaken: () => void;
}

/**
 * The opened card's agent: who Start sends it to, chosen in its line with New message's To list. The choice is kept on
 * the card (`route`) and nothing is sent until Start.
 */
export function useCardAgent(input: CardAgentInput) {
  const { card, home, phone, projectRoot, waits } = input;
  const self = input.machines.find((m) => m.self) ?? null;
  const from = farMachine(card);
  const takes = (id: string) => inboxMarksHave(input.machines.find((m) => m.id === id)?.marks, 'card-take');
  // An older Inbox holds the card: it keeps no choice and lets no card go, so only its own agents, for this window.
  const keeps = from === null || takes(from);
  // The choice as pressed, until the card brings it back (or for good, where the card's computer keeps none).
  const [picked, setPicked] = useState<InboxCardRoute | null>(null);
  useEffect(() => {
    if (keeps) setPicked(null);
  }, [card.route?.key, keeps]);
  const shown = picked ? { ...card, route: picked } : card;
  const launch = shown.route && 'launch' in shown.route.to ? shown.route.to.launch : null;
  const launchOn = launch ? (shown.route!.machine ? (shown.route!.machine === self?.id ? null : shown.route!.machine) : from) : null;
  const trustPick = launch && !launch.folder ? { agent: launch.agent, project: launch.project.id } : null;

  const hereRead = useComposeSessions(waits && trustPick !== null && launchOn === null, undefined, trustPick);
  const here = useHeldStarts(hereRead.model ?? input.sessions);
  const linked = waits && input.machines.some((m) => !m.self && m.state !== 'revoked');
  const there = useHeldReads(useMachineLaunches(linked, trustPick && launchOn ? { ...trustPick, machine: launchOn } : null));
  const reach = useMemo(
    () => there.machines.filter((m) => !m.self && (m.id === from || (keeps && inboxMarksHave((m as MachineView).marks, 'card-take')))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [there.machines, from, keeps],
  );
  const projects = here?.projects ?? [];
  const { linkedSessions } = useLinkedTarget(linked, there, projects, null);
  const sessionsOn = (machine: string | null) => (machine === null ? (here?.projects ?? null) : there.reads.has(machine) ? (linkedSessions.get(machine) ?? null) : null);
  const agent = waits ? cardAgentOf({ card: shown, self: self?.id ?? null, projectRoot, sessionsOn, lastSent: input.lastSent }) : null;

  const nameOf = useSessionNames();
  const machineName = (id: string | null) => (id === null ? (self?.name ?? 'This computer') : (input.machines.find((m) => m.id === id)?.name ?? there.machines.find((m) => m.id === id)?.name ?? 'the other computer'));
  const current = { id: card.project_id, root: projectRoot };
  const groups = useMemo(() => composeGroups(here?.projects ?? [], from === null ? current : null, input.lastSent), [here, from, card.project_id, projectRoot, input.lastSent]);
  const machines = useMemo<ToMachine[]>(() => {
    const mine: ToMachine = { key: HERE, machine: null, name: self?.name ?? 'This computer', self: true, asleep: false, since: null, home, groups, launch: null, notice: null };
    const all = linkedToMachines(mine, reach, there.reads, linkedSessions, input.lastSent, here?.launch);
    return keeps ? all : all.filter((m) => m.machine === from);
  }, [self?.name, home, groups, reach, there.reads, linkedSessions, input.lastSent, here?.launch, keeps, from]);
  const canPick = machines.some((m) => m.groups.some((g) => g.sessions.length > 0) || m.launch !== null);
  const settled = here !== null && (!linked || there.settled);

  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<'to' | 'folder' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(null);
    trigger.current?.focus();
  };

  const choose = async (next: CardAgent) => {
    setError(null);
    const machine = next.machine === from ? {} : { machine: next.machine ?? self!.id, machine_name: machineName(next.machine) };
    const mine = { key: newUuid(), at: '', ...machine, to: routeTo(next) };
    setPicked(mine);
    if (!keeps) return;
    try {
      input.onChanged((await inboxApi.editCard(card.id, { op: 'route', route: { to: mine.to, ...(card.sent ? { sent: card.sent.at } : {}), ...machine } })).card);
      setPicked((now) => (now === mine ? null : now));
    } catch (cause) {
      if (cause instanceof InboxHeldError) return;
      setPicked((now) => (now === mine ? null : now));
      setError(cause instanceof Error ? cause.message : 'Not saved.');
    }
  };

  // Start new: the folder and model beside it, as New message has them.
  const blockOf = (machine: string | null) => (machine === null ? here?.launch : there.reads.get(machine)?.launch);
  const block = launch ? blockOf(launchOn) : undefined;
  const offered = launch ? block?.agents.find((a) => a.agent === launch.agent) : undefined;
  const held = launch ? heldStartOf(block, launch.agent) : null;
  const folder = launch && !launch.folder && !launch.scratch ? (block?.projects.find((p) => p.id === launch.project.id) ?? { ...launch.project, exists: !block }) : launch ? { ...launch.project, exists: true } : null;
  const launchHome = launchOn ? (there.reads.get(launchOn)?.home ?? null) : home;
  const { model: launchModel, effort, primary_agent } = launch ?? {};
  const kept: InboxLaunchChoice | null = launchModel || effort || primary_agent ? { ...(launchModel ? { model: launchModel } : {}), ...(effort ? { effort } : {}), ...(primary_agent ? { primary_agent } : {}) } : null;
  const bare = (l: NonNullable<typeof launch>) => {
    const { model: _model, effort: _effort, primary_agent: _primary, ...rest } = l;
    return rest;
  };
  const choice = useLaunchChoice(launch ? `${launchOn ?? ''}:${launch.agent}` : null, offered?.choices, phone, {
    defaultFor: trustPick?.project ?? null,
    kept,
    onPick: (next) => launch && void choose({ kind: 'launch', machine: launchOn, launch: { ...bare(launch), ...next } }),
  });
  const trust = (launch && folder?.exists && offered?.untrusted?.[launch.project.id]) || null;
  const groupsFor = (agentId: string) =>
    launchGroups({
      agent: agentId as ComposeStart['agent'],
      self: { launch: keeps || from === null ? here?.launch : undefined, home, id: self?.id ?? null, name: self?.name ?? null },
      machines: reach,
      reads: there.reads,
    });
  const pickStart = (start: ComposeStart) => {
    const at = start.project as MachineLaunchProject;
    const lacks = !blockOf(at.machine ?? null)?.agents.some((a) => a.agent === start.agent);
    const project = (lacks ? projectWithAgent(groupsFor(start.agent).groups, at) : null) ?? at;
    close();
    void choose({ kind: 'launch', machine: project.machine ?? null, launch: { agent: start.agent, name: start.name, project: { id: project.id, name: project.name, root: project.root }, ...(project.id === SCRATCH_PICK ? { scratch: true as const } : {}) } });
  };
  const pickFolder = (where: { project: { id: string; name: string; root: string }; folder?: string; create?: true; scratch?: true }, machine: string | null) => {
    if (!launch) return;
    const { project: _project, folder: _folder, create: _create, scratch: _scratch, ...rest } = machine === launchOn ? launch : { ...bare(launch), model: undefined };
    setOpen(null);
    void choose({ kind: 'launch', machine, launch: { ...rest, ...where, project: { id: where.project.id, name: where.project.name, root: where.project.root } } });
  };
  const pickSession = (target: ComposeTarget, machine: string | null) => {
    close();
    void choose({ kind: 'session', session: target.session, host: target.host, name: nameOf(target), target, machine });
  };

  const own = useRef(newUuid());
  const [busy, setBusy] = useState(false);
  const pressed = useRef(false);
  /** Start. Answers whether the card was sent. */
  const start = async (): Promise<boolean> => {
    if (!agent) {
      setOpen('to');
      return false;
    }
    if (pressed.current) return false;
    const on = agent.machine === null ? null : (there.machines.find((m) => m.id === agent.machine) ?? null);
    const blocked = agent.kind === 'launch' && folder ? startStatusLine({ agent: agent.launch.agent as ComposeStart['agent'], name: agent.launch.name, project: folder }, held) : '';
    if (blocked) {
      setError(blocked);
      return false;
    }
    if (on && on.state !== 'online') {
      setError(`${on.name} is asleep.`);
      return false;
    }
    pressed.current = true;
    setBusy(true);
    setError(null);
    try {
      const sent = await startCard({
        card,
        agent: agent.kind === 'launch' ? { ...agent, launch: { ...bare(agent.launch), ...choice.send } } : { ...agent, name: agent.target ? nameOf(agent.target) : agent.name },
        self: self ? { id: self.id, name: self.name } : null,
        machineName,
        key: keeps ? null : (picked?.key ?? own.current),
        tagName: input.tagName,
        trust: trust ? { folder: trust.folder, facts: trust.facts ?? [] } : null,
        thread: agent.kind === 'session' && agent.machine === from ? input.thread(agent.session) : null,
        onCard: input.onChanged,
      });
      own.current = newUuid();
      setPicked(null);
      input.onChanged(sent);
      if (agent.kind === 'session') input.onSent(agent.session);
      return true;
    } catch (cause) {
      if (cause instanceof InboxApiError && (cause.code === 'agent_has_it' || cause.code === 'cannot_take_back')) input.onTaken();
      else setError(cause instanceof InboxApiError || cause instanceof InboxHeldError ? cause.message : 'Not sent. Try again.');
      return false;
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const target = agent?.kind === 'session' ? agent.target : null;
  const name = target ? nameOf(target) : agent?.kind === 'session' ? agent.name : null;
  // The card's own project stands beside the agent already.
  const away = target && !isCloudTarget(target) && target.project.id !== card.project_id && target.project.root !== projectRoot ? target.project.name : null;
  const apart = target ? (apartTails((sessionsOn(agent!.machine) ?? []).flatMap((g) => g.sessions.map((s) => ({ ...s, project: g.project }))), nameOf).get(target.session) ?? null) : null;
  const elsewhere = agent && agent.machine !== null ? machineName(agent.machine) : null;
  const selected = agent?.kind === 'session' ? agent.session : agent ? toStartKey(agent.machine, agent.launch.agent, agent.launch.project.id) : null;
  const startLaunch = here?.launch && here.launch.projects.length === 0 && here.launch.scratch ? { ...here.launch, projects: [scratchProject(here.launch.scratch.root)] } : here?.launch;
  const toStart = startLaunch && startLaunch.agents.length > 0 && startLaunch.projects.length > 0 ? { launch: startLaunch, current } : null;
  const opensOn = agent?.machine ?? from ?? HERE;
  const folderGroups = open === 'folder' && launch ? groupsFor(launch.agent) : null;

  const scratchRow = (root: string, at: string | null, starts: typeof offered) => ({ folder: tildePath(root, at), root: tildePath(root, at), trusted: starts?.scratch_trusted !== false || !!starts.untrusted?.[SCRATCH_PICK], agentName: launch!.name });

  /** The line's control: who it goes to, a menu like the tag's and the priority's. */
  const line = (
    <>
      <button
        ref={trigger}
        type="button"
        className="ib-crdp-ini ib-crdp-agent"
        data-compose-to={agent?.kind === 'session' ? agent.session : agent ? 'start' : 'choose'}
        data-card-agent=""
        aria-haspopup={phone ? 'dialog' : 'listbox'}
        aria-expanded={open === 'to'}
        data-popup-open={open === 'to' ? '' : undefined}
        disabled={!canPick && settled}
        aria-label={`Agent: ${agent?.kind === 'launch' ? toStartWords(agent.launch.name) : target ? toNamedWords(target, name, elsewhere, apart) : agent ? (name ?? hostLabel(agent.host)) : canPick || !settled ? 'choose an agent' : NOBODY}. Change`}
        onClick={() => setOpen((was) => (was === 'to' ? null : 'to'))}
      >
        {agent ? (
          <AgentWords
            host={agent.kind === 'launch' ? agent.launch.agent : agent.host}
            session={agent.kind === 'launch' ? null : agent.session}
            name={agent.kind === 'launch' ? `New ${agent.launch.name}` : name}
            label={agent.kind === 'launch' ? null : target && isCloudTarget(target) ? 'cloud agent' : hostLabel(agent.host, target?.runtime)}
            project={agent.kind === 'launch' ? null : [away, apart, elsewhere].filter(Boolean).join(' · ')}
          />
        ) : (
          <span>{canPick ? 'Choose an agent' : settled ? NOBODY : 'Looking for live agents…'}</span>
        )}
        {(canPick || !settled) && <Icon name="chevD" size={13} />}
      </button>
      {choice.button('ib-crdp-ini')}
      {(launch || elsewhere) && ROW_ENDS}
      {launch && folder && (
        <button
          type="button"
          className="ib-crdp-ini"
          data-compose-folder={folder.id}
          data-missing={folder.exists ? undefined : ''}
          aria-haspopup="listbox"
          aria-expanded={open === 'folder'}
          aria-label={`Start in: ${folder.name}${launchOn !== from || elsewhere ? `, on ${machineName(launchOn)}` : ''}. Change`}
          onClick={() => setOpen((was) => (was === 'folder' ? null : 'folder'))}
        >
          <Icon name="folder" size={14} />
          <span dir="auto">{folder.exists ? folder.name : <s>{folder.name}</s>}{elsewhere && ` · ${elsewhere}`}</span>
          <Icon name="chevD" size={13} />
        </button>
      )}
    </>
  );

  /** What the controls open, under the line; a phone's To is its sheet. */
  const host = typeof document !== 'undefined' ? (trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null) : null;
  const lists = (
    <>
      {phone && <PhoneToSheet open={open === 'to'} host={host} groups={groups} selected={selected} start={toStart} onStart={pickStart} onPick={pickSession} onClose={close} machines={machines} opensOn={opensOn} />}
      <div className="ib-crdp-pick">
        {!phone && open === 'to' && <ToPicker groups={groups} selected={selected} home={home} phone={false} start={toStart} onStart={pickStart} onPick={pickSession} onClose={close} machines={machines} opensOn={opensOn} />}
        {choice.menu()}
        {open === 'folder' && launch && folder && (
          <FolderMenu
            projects={block?.projects ?? []}
            selected={folder.id}
            selectedMachine={launchOn}
            groups={folderGroups?.grouped ? folderGroups.groups.map((g) => ({ ...g, scratch: g.scratch ? scratchRow(g.scratch.root, g.home, blockOf(g.machine)?.agents.find((a) => a.agent === launch.agent)) : null })) : null}
            scratch={block?.scratch ? scratchRow(block.scratch.root, launchHome, offered) : null}
            onScratch={(machine) => {
              const root = blockOf(machine)?.scratch?.root;
              if (root) pickFolder({ project: scratchProject(root), scratch: true }, machine);
            }}
            onFolder={(path, called, machine, create) => {
              const known = create ? undefined : blockOf(machine)?.projects.find((p) => p.exists && tildePath(p.root, machine ? (there.reads.get(machine)?.home ?? null) : home) === path);
              pickFolder(known ? { project: known } : { project: folderProject(path, called), folder: path, ...(create ? { create: true as const } : {}) }, machine);
            }}
            folderPicked={launch.folder ? { folder: launch.folder, machine: launchOn } : null}
            agentName={launch.name}
            home={home}
            phone={phone}
            onPick={(project, machine) => pickFolder({ project }, machine)}
            onClose={close}
          />
        )}
      </div>
    </>
  );

  return { agent, line, lists, error, clearError: () => setError(null), start, busy, trust, trustFolder: trust ? tildePath(trust.folder, launchHome) : '', nobody: settled && !canPick && !agent, reading: !agent && sessionsOn(from) === null, folder: launch !== null };
}

/** Who, as New message's To names it: the mark, the session's own name, then its agent, project and computer. */
function AgentWords({ host, session, name, label, project }: { host: string; session: string | null; name: string | null; label: string | null; project: string | null }) {
  const after = [name ? label : null, project].filter(Boolean).join(' · ');
  const whole = [name ?? label, after].filter(Boolean).join(' · ');
  return (
    <>
      <HostMark host={host} agent={session ?? undefined} />
      <Tip content={whole} when={(el) => isTextCut(el) || [...el.children].some((part) => isTextCut(part))}>
        <span className="ib-crdp-aw" dir="auto">
          <b>{name ?? label}</b>
          {after && <span className="ib-crdp-aa">{` · ${after}`}</span>}
        </span>
      </Tip>
    </>
  );
}

/** Start, with what the agent will be trusted with behind its question mark, as New message's Trust and start. */
export function StartCardButton({ agent, onStart }: { agent: ReturnType<typeof useCardAgent>; onStart: () => void }) {
  const [asked, setAsked] = useState(false);
  const facts = agent.trust?.facts ?? [];
  const open = asked && facts.length > 0;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const at = event.target as Element | null;
      if (at && !at.closest('[data-compose-trust-ask], [data-compose-trust-circle]')) setAsked(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  const button = (
    <button type="button" className={`ib-btn${agent.agent ? ' ib-pri' : ''}`} disabled={agent.nobody || agent.busy || agent.reading} data-card-start="" onClick={onStart}>
      <Icon name="play" size={15} />
      {agent.trust ? 'Trust and start' : 'Start'}
    </button>
  );
  return (
    <>
      {agent.nobody ? <Tip content={`${NOBODY}.`}>{button}</Tip> : button}
      {facts.length > 0 && (
        <button
          type="button"
          className="ib-iconbtn"
          data-compose-trust-circle=""
          aria-label="What starting here trusts"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setAsked((was) => !was)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !open) return;
            event.stopPropagation();
            setAsked(false);
          }}
        >
          <Icon name="question" size={16} />
        </button>
      )}
      {open && <TrustDetails folder={agent.trustFolder} facts={facts} said={null} />}
    </>
  );
}

/** The agent line's own row: with a computer or a state, what follows starts the next one. */
const ROW_ENDS = <span className="ib-crdp-br" aria-hidden="true" />;

const RUN_WORDS = { starting: 'starting', cloning: 'cloning', working: 'working' } as const;

/**
 * Who has a card that was sent or begun: the session by its name, its agent, project and computer, whether it works now,
 * and, while the card waits in Todo, how its message stands, in the thread's own words.
 */
export function CardHolder({
  card,
  row,
  target,
  machine,
  state,
  local,
}: {
  card: InboxCardWire;
  /** The list row of the thread it was sent in. */
  row: InboxListRow | null;
  /** Its running session, or null when it does not run (or is not read yet). */
  target: ComposeTarget | null;
  machine: string | null;
  state: ReturnType<typeof agentState>;
  /** This window is on the Inbox's own computer, whose Terminal it can open. */
  local: boolean;
}): { who: ReactNode; delivery: ReactNode } {
  const agent = card.agent?.kind === 'agent' ? card.agent : null;
  const nameOf = useSessionNames();
  const groups = useInboxAgentsWho(true);
  const [failed, setFailed] = useState<string | null>(null);
  if (!agent) return { who: null, delivery: null };
  const known = agent.session ? groups?.flatMap((g) => g.agents).find((a) => a.session === agent.session || (a.launch && `launch:${a.launch.id}` === agent.session)) : undefined;
  const name = target ? nameOf(target) : (card.sent?.session_name ?? (agent.session && agent.host ? nameOf({ session: agent.session, host: agent.host }) : null));
  const waiting = isInboxCardSentWaiting(card);
  // Only while there is something to say: once it has the message and works, its name and state are enough.
  const quiet = row?.delivery?.state === 'delivered';
  const run = waiting && row?.run ? RUN_WORDS[row.run] : null;
  const says = run ?? state;
  const place = target?.place?.line ?? known?.place?.line ?? null;
  const launch = known?.launch && !known.launch.rex && !known.launch.t3 && !known.launch.orca && !known.boat ? known.launch : null;
  const opens = local && launch && !machine && known?.live ? launch.id : null;
  const label = agent.session && isCloudTarget({ session: agent.session, host: agent.host ?? '' }) ? 'cloud agent' : inboxAgentName(agent);
  return {
    who: (
      <>
      <span className="ib-crdp-has" data-card-holder={agent.session ?? ''}>
        {agent.host ? <AgentWords host={agent.host} session={agent.session} name={name} label={label} project={[target && target.project.id !== card.project_id ? target.project.name : null, machine].filter(Boolean).join(' · ')} /> : (
          <>
            <AuthorMark author={agent} />
            <b>{inboxAgentName(agent)}</b>
          </>
        )}
        {says && (
          <>
            <span className="ib-tdot" aria-hidden="true" />
            <span className="ib-crdp-state" data-agent-state={says}>
              <span className="ib-crdp-sdot" aria-hidden="true" />
              {says}
            </span>
          </>
        )}
        {place && (
          <>
            <span className="ib-tdot" aria-hidden="true" />
            <span dir="auto">{place}</span>
          </>
        )}
        {opens && (
          <button type="button" className="ib-lnk" data-card-open-terminal="" onClick={() => void inboxApi.launchOpen(opens).then(() => setFailed(null), (cause) => setFailed(cause instanceof Error ? cause.message : 'Not opened.'))}>
            Open in Terminal
          </button>
        )}
      </span>
      {ROW_ENDS}
      </>
    ),
    delivery:
      failed || (waiting && !run && !quiet && rowDeliveryKnown(row?.delivery)) ? (
        <p className="ib-crdp-sent" data-card-delivery={row?.delivery?.state} role={failed ? 'alert' : undefined}>
          {!failed && <DeliveryTick delivery={row!.delivery!} />}
          {failed ?? rowDeliveryLine(row!.delivery!, undefined, undefined, name)}
        </p>
      ) : null,
  };
}
