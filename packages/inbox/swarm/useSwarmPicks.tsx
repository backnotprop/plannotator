import { cloneElement, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Icon } from '../icons';
import { linkedMachineFacts } from '../inboxUrl';
import { hostLabel, type ComposeStart, type ComposeTarget } from '../compose/model';
import { toNamedWords, toSessionWords, toStartWords } from '../compose/toName';
import { AgentPill } from '../components/AgentPill';
import { Tip } from '../components/Tip';
import { ToPicker } from '../compose/ToPicker';
import { PhoneToSheet } from '../compose/PhoneToSheet';
import { agentsPickable, nthStartKey, toStartKey, type ToMachine } from '../compose/toMachines';
import type { StartToSend } from '../thread/newAgents';
import type { StartThreadInput } from '../api';
import { needSwarmStarts } from './swarmApi';
import { SwarmBadge } from './SwarmBadge';
import { SWARM_TO_MARKS_DESK, SwarmToButton } from './SwarmToButton';
import { carriesSwarm, swarmWordsFor } from './swarmSkillWords';
import { useSwarmTip } from './useSwarmTip';

/** One more agent in New thread's To: the session and the computer it is on (To's machine key). */
export interface SwarmPick {
  target: ComposeTarget;
  machineKey: string;
}

/** One more agent in New thread's To that Send starts: its row's key in the list, and what it starts. */
export interface SwarmNewPick {
  key: string;
  start: ComposeStart;
}

const nthOf = (key: string) => Number(key.split('#')[1] ?? 1);
/** "New Codex", the second "New Codex 2": what the `@` list calls one it starts (thread/newAgents.ts). */
const newName = (p: SwarmNewPick) => `New ${p.start.name}${nthOf(p.key) > 1 ? ` ${nthOf(p.key)}` : ''}`;

/** The new agents as Send carries them, each with its computer's last model and effort. */
export function swarmNewStarts(news: readonly SwarmNewPick[], machine: ToMachine | undefined): StartToSend[] {
  return news.map((p) => {
    const last = machine?.launch?.agents.find((a) => a.agent === p.start.agent)?.choices?.last;
    return { id: `new:${p.start.agent}:${nthOf(p.key)}`, label: newName(p), launch: { agent: p.start.agent, project_id: p.start.project.id, ...(last?.model ? { model: last.model } : {}), ...(last?.effort ? { effort: last.effort } : {}), ...(last?.primary_agent ? { primary_agent: last.primary_agent } : {}) } };
  });
}

/** New thread's other agents as Send carries them: each `{ host, session }`, with `machine` when it runs on another computer than the thread's. */
export function swarmPickTags(picks: readonly SwarmPick[], machines: readonly ToMachine[], threadMachine: string | null, selfId: string | null): NonNullable<StartThreadInput['tags']> {
  return picks.map((p) => {
    const on = machines.find((m) => m.key === p.machineKey)?.machine ?? null;
    // The thread's own computer needs no `machine`; this computer, seen from a linked one, is named by its id.
    const machine = on === threadMachine ? null : (on ?? selfId);
    return { host: p.target.host, session: p.target.session, ...(machine ? { machine } : {}) };
  });
}

/**
 * New thread's other agents and the Swarm badge (docs/agent-guides/inbox-swarm.md, "Starting a swarm"), while Swarm
 * is on (swarmOn.ts; off, ComposeDialog draws none of this). After the first pick a `+` (Add an agent) opens the same
 * picker over every computer To reaches (an agent on a linked computer works in the thread too), each picked row
 * checked; a pick adds or removes an agent. The `+` stays however many are in To (the owner, 2026-12-08), disabled with
 * a Tip saying why while no other agent is running. With a second agent in To a computer's To is one button on one line
 * (`deskTo`, the owner 2026-12-07: "just stack the icons staggered like on top of each other slightly"): the agents'
 * marks stacked, "N agents", a Tip naming them; it opens the same list, where taking out To's first makes the next one
 * To. Send carries `tags`: one thread with every agent in it, each handed it with its own delivery.
 *
 * A phone (layout B, the owner's pick 2026-11-28) has none of that in its row: To's one button there says who gets
 * the words (`phoneTo`: the agent's name, or the marks and "N agents"), and it opens To's own list with every agent
 * picked checked and the badge at its head. With one agent and Swarm off a pick changes To, as To's list does, and a
 * `+` at a row's end adds it; with Swarm on or several agents a pick adds or takes out an agent and the list stays
 * open; taking out To's first makes the next one To. A start row starts a new session in To, as To's list does, in
 * the same project. Swarm on, the button wears the badge's look.
 *
 * The badge is there, quiet, once To has an agent. A second agent added, or (on a computer) a new agent being started,
 * plays its Gather once; then it rests off. Its state IS "the words carry the `/swarm` skill": a press puts `/swarm` in the words
 * or takes it out, and typing `/swarm` turns it on the same way (swarmSkillWords.ts). The Send pastes the approved
 * skill text, and the server makes the thread a swarm from it.
 */
export function useSwarmPicks(input: {
  /** A session's name as To names it (compose/sessionNames.tsx `useSessionNames`, New thread's own). */
  nameOf: (target: ComposeTarget) => string | null;
  /** Swarm is on (swarmOn.ts); off, nothing is drawn and Send adds nothing. */
  on: boolean;
  /** New thread's Coordinator is ticked: drawn and sent as off, the other agents kept for when it is unticked. */
  held?: boolean;
  /** The first pick in To, if it is a running session (and the linked computer's name it is on, if it is). */
  first: { session: string; machineKey: string; target: ComposeTarget; machineName: string | null } | null;
  /** A new session To starts at Send, on that computer: its agent's name, and the agent (its mark). */
  starting: { machineKey: string; name: string; host?: string; key: string } | null;
  /** The thread's project: a new agent beside To starts there. */
  project: { id: string | null; root: string; name: string } | null;
  machines: readonly ToMachine[];
  /** The computer the thread is made on (a linked computer's id; null: this one), and this computer's id. */
  threadMachine: string | null;
  selfId: string | null;
  home: string | null;
  phone: boolean;
  host: HTMLElement | null;
  /** Says a line under the words. */
  say: (line: string) => void;
  /** Back to the words after a pick. */
  after: () => void;
  /** The words being written, and how to change them (the badge's press). */
  words: string;
  setWords: (change: (words: string) => string) => void;
  /** A phone's one list is To's own too: the row To names (or a start's key), To's own picks, and what To can start where. */
  to: { selected: string | null; start: (start: ComposeStart) => void; pick: (target: ComposeTarget) => void; launch: ComponentProps<typeof PhoneToSheet>['start']; ref?: RefObject<HTMLButtonElement | null> };
}) {
  const [picks, setPicks] = useState<SwarmPick[]>([]);
  const [news, setNews] = useState<SwarmNewPick[]>([]);
  const [open, setOpen] = useState(false);
  const firstSession = input.first?.session ?? null;
  const keeps = input.on && (!!input.first || !!input.starting);
  const anchor = keeps && !input.held;
  const on = carriesSwarm(input.words);

  // To emptied, or its pick is one of the others now: that one leaves the others.
  useEffect(() => {
    setPicks((had) => {
      const kept = keeps ? had.filter((p) => p.target.session !== firstSession) : [];
      return kept.length === had.length ? had : kept;
    });
  }, [firstSession, keeps]);

  // The Gather once for a second agent added, and once for a new agent being started; then the badge rests. A phone's
  // To list changes its one agent too (a new session among them): only a second agent plays it there.
  const [highlight, setHighlight] = useState(0);
  const had = useRef({ several: false, starting: false });
  const several = picks.length + news.length > 0;
  const starting = anchor && !!input.starting && !input.phone;
  // Before paint, so the badge never shows a frame of rest before its Gather.
  useLayoutEffect(() => {
    const before = had.current;
    had.current = { several, starting };
    if ((several && !before.several) || (starting && !before.starting)) setHighlight((n) => n + 1);
  }, [several, starting]);

  // A new agent starts on the thread's computer, in its project.
  const current = input.project;
  const startsThere = !!current?.id && (!input.threadMachine || !!linkedMachineFacts(input.threadMachine)?.marks.includes('swarm-starts'));
  const machines = useMemo(
    () => input.machines.map((m) => (m.machine === input.threadMachine && startsThere ? { ...m, current, cloud: null } : { ...m, launch: null, notice: null, cloud: null })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [input.machines, input.threadMachine, current?.id, current?.root, startsThere],
  );
  const startingKey = input.starting?.key ?? null;
  const checked = useMemo(() => new Set([...picks.map((p) => p.target.session), ...(startingKey ? [startingKey] : []), ...news.map((p) => p.key)]), [picks, news, startingKey]);
  // Another project or computer in To: the new ones start there instead, and one that can't leaves To with a line saying so.
  const there = machines.find((m) => m.machine === input.threadMachine)?.launch;
  const kinds = there?.agents;
  const place = `${input.threadMachine ?? ''}:${current?.id ?? ''}`;
  const placed = useRef(place);
  useEffect(() => {
    const moves = placed.current !== place;
    placed.current = place;
    if (!keeps) return setNews((was) => (was.length ? [] : was));
    // To as it was, its computer no longer starting any: they stay, and the Send is refused (`needSwarmStarts`).
    if (news.length === 0 || (!moves && !startsThere)) return;
    const can = (p: SwarmNewPick) => startsThere && (!kinds || kinds.some((a) => a.agent === p.start.agent));
    const gone = news.filter((p) => !can(p));
    const project = there?.projects.find((p) => p.id === current?.id);
    const nth = new Map<string, number>(startingKey ? [[startingKey, 1]] : []);
    const moved = news.filter(can).map((p) => {
      const base = toStartKey(input.threadMachine, p.start.agent, current!.id!);
      nth.set(base, (nth.get(base) ?? 0) + 1);
      return { key: nthStartKey(base, nth.get(base)!), start: { ...p.start, project: project ?? { ...p.start.project, id: current!.id!, root: current!.root, name: current!.name } } };
    });
    if (gone.length > 0) input.say(`${gone.map(newName).join(', ')} can't start there, so ${gone.length > 1 ? 'they were' : 'it was'} taken out of To.`);
    if (gone.length > 0 || moved.some((p, i) => p.key !== news[i]!.key)) setNews(moved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, keeps, startsThere, kinds, startingKey]);
  const flipNew = (start: ComposeStart, key: string) => {
    if (key === startingKey) return;
    const base = key.split('#')[0]!;
    setNews((was) => {
      if (!was.some((p) => p.key === key)) return [...was, { key, start }];
      // One of several of a kind taken out: the numbers stay without a gap.
      let nth = startingKey === base ? 2 : 1;
      return was.filter((p) => p.key !== key).map((p) => (p.key.split('#')[0] === base ? { ...p, key: nthStartKey(base, nth++) } : p));
    });
  };
  // The sessions running now: To's first taken out, the next one still running is To (one that ended can't be).
  const live = useMemo(() => new Set(input.machines.flatMap((m) => m.groups.flatMap((g) => g.sessions.map((s) => s.session)))), [input.machines]);
  // The ones the list lets a person pick now: an asleep computer's agents are shown there, never picked.
  const ready = useMemo(() => new Set(input.machines.filter(agentsPickable).flatMap((m) => m.groups.flatMap((g) => g.sessions.map((s) => s.session)))), [input.machines]);
  /** To's first taken out: the first other agent still running is To, and the ended ones leave (none can take words). */
  const promote = () => {
    const next = picks.find((p) => live.has(p.target.session));
    if (!next) {
      const first = news[0];
      if (!first) return;
      setNews((was) => was.slice(1));
      return input.to.start(first.start);
    }
    setPicks((was) => was.filter((p) => live.has(p.target.session)));
    input.to.pick(next.target);
  };
  const stackRef = useRef<HTMLButtonElement | null>(null);
  /** The button that opened the list (the `+` or the stack): Escape gives focus back to it. */
  const openedBy = useRef<HTMLElement | null>(null);

  /** Adds the agent beside To, or takes it out; To's own first is never one of them. */
  const flip = (target: ComposeTarget, machine: string | null) => {
    const machineKey = input.machines.find((m) => (m.machine ?? null) === (machine ?? null))?.key ?? input.first?.machineKey ?? '';
    if (target.session !== firstSession) setPicks((was) => (was.some((p) => p.target.session === target.session) ? was.filter((p) => p.target.session !== target.session) : [...was, { target, machineKey }]));
  };
  const toggle = (target: ComposeTarget, machine: string | null) => {
    // Several in To (one button for them all): To's own first taken out, the next is To.
    if (target.session === firstSession) promote();
    else flip(target, machine);
    setOpen(false);
    input.after();
  };

  const toggleNew = (start: ComposeStart, key: string) => {
    flipNew(start, key);
    setOpen(false);
    input.after();
  };

  // A phone's badge is in the list: its first-time note waits for the list, and a Gather it missed plays there once
  // (counted as seen when the list closes, so the badge mounts with it still due).
  const [gathered, setGathered] = useState(0);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) setGathered(highlight);
    wasOpen.current = open;
  }, [open, highlight]);
  const tip = useSwarmTip(anchor && highlight > 0 && (!input.phone || open), on);
  const asIs = (pill: ReactNode) => pill;
  if (!anchor) return { row: null, phoneTo: asIs, deskTo: asIs, picker: null, send: () => ({}), picks, several: false, on: false };

  // Add an agent stays beside To however many are in it (the owner, 2026-12-08: "I just always want the ability to add
  // agents. Especially when I start swarming, the plus button goes away"): it was drawn only while To had one agent.
  // With no other agent to pick it stays, disabled, and its Tip says why. Disabled by `aria-disabled`, never `disabled`:
  // it keeps focus, so a keyboard or a screen reader reaches it and hears why; a press does nothing.
  const others = [...ready].some((session) => session !== firstSession && !checked.has(session)) || machines.some((m) => !!m.launch?.agents.length);
  const off = !others && !open;
  const add = (
    <Tip content={others ? null : 'No other agent is running.'}>
      <button
        type="button"
        className="ib-swarm-add"
        data-compose-add-agent=""
        aria-label={others ? 'Add an agent' : 'Add an agent. No other agent is running.'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={off ? 'true' : undefined}
        onClick={(e) => {
          if (off) return;
          openedBy.current = e.currentTarget;
          setOpen((was) => !was);
        }}
      >
        <Icon name="plus" size={16} />
      </button>
    </Tip>
  );
  const badge = (
    <span className="ib-swarm-end">
      <SwarmBadge
        on={on}
        appear={input.phone && highlight > gathered}
        highlight={highlight}
        onToggle={(next) => {
          tip.close();
          input.setWords((words) => swarmWordsFor(words, next));
        }}
        tip={tip.node}
      />
    </span>
  );

  /** A computer: the badge, in To's row after To and its `+` (`deskTo`). */
  const row: ReactNode = input.phone ? null : badge;
  /**
   * A phone's list. One agent in To and Swarm off: a row is To's own list's, a tap puts it in To and closes the list
   * (a `+` at a row's end adds it instead). Swarm on, or two or more agents: a tap adds or takes out, the list stays
   * open; To's first taken out, the next is To; the last one stays.
   */
  const one = !several && !on;
  const phonePick = (target: ComposeTarget, machine: string | null) => {
    if (one) {
      setOpen(false);
      input.to.pick(target);
      return input.after();
    }
    if (target.session !== firstSession) return flip(target, machine);
    promote();
  };
  /** A linked computer's name, as To names the computer its agent is on; null for this one. */
  const machineNameOf = (key: string) => {
    const m = input.machines.find((x) => x.key === key);
    return m && !m.self ? m.name : null;
  };
  /** A phone: To's own pill (one agent) or the several agents' button, each opening the one list. */
  const phoneTo = (pill: ReactNode): ReactNode => {
    if (!input.phone || !isValidElement(pill) || pill.type !== AgentPill) return pill;
    const props = (pill as ReactElement<ComponentProps<typeof AgentPill>>).props;
    const attrs = { ...props.attrs, 'data-swarm': on ? 'on' : 'off' };
    const tap = () => setOpen((was) => !was);
    if (!several) return cloneElement(pill as ReactElement<ComponentProps<typeof AgentPill>>, { open: open || props.open, onClick: tap, attrs });
    // Said as To says one agent (its project, its computer, "a new … session"), so two of one agent stay apart.
    const firstWords = input.first ? toSessionWords(input.first.target, input.first.machineName) : input.starting ? toStartWords(input.starting.name) : (props.label ?? '');
    const names = [firstWords, ...picks.map((p) => toSessionWords(p.target, machineNameOf(p.machineKey))), ...news.map(newName)];
    const marks = [{ host: props.host ?? '', agent: props.agent ?? null, key: 'to' }, ...picks.map((p) => ({ host: p.target.host, agent: p.target.session, key: p.target.session })), ...news.map((p) => ({ host: p.start.agent as string, agent: null, key: p.key }))];
    return <SwarmToButton marks={marks} on={on} open={open} onClick={tap} buttonRef={props.buttonRef} attrs={props.attrs} ariaLabel={`To: ${names.slice(0, -1).join(', ')} and ${names.at(-1)}. Change`} />;
  };
  /**
   * A computer: To's own button (one agent), or with more than one the one button for them all, on one line however
   * many: up to five marks stacked, "N agents", a Tip naming each (as the list does: its name, else its agent and
   * project). It opens the list with each of them checked. A new session in To keeps its name field (StartName.tsx),
   * the stack after it on the same line.
   */
  const deskTo = (button: ReactNode): ReactNode => {
    if (input.phone) return button;
    // To and its `+` are one piece of the row: a row too narrow for one line wraps around it, never between them.
    const who = (to: ReactNode) => (
      <span className="ib-swarm-who">
        {to}
        {add}
      </span>
    );
    if (!several) return who(button);
    const said = (target: ComposeTarget, machineKey: string) => {
      const name = input.nameOf(target);
      const words = toNamedWords(target, name, machineNameOf(machineKey));
      return { name: name ?? `${hostLabel(target.host, target.runtime)} · ${target.project.name}`, words };
    };
    const first = input.first ? said(input.first.target, input.first.machineKey) : { name: `New ${input.starting?.name ?? ''} session`, words: toStartWords(input.starting?.name ?? '') };
    const all = [first, ...picks.map((p) => said(p.target, p.machineKey)), ...news.map((p) => ({ name: newName(p), words: newName(p) }))];
    const marks = [
      input.first ? { host: input.first.target.host, agent: input.first.target.session, key: 'to' } : { host: input.starting?.host ?? '', agent: null, key: 'to' },
      ...picks.map((p) => ({ host: p.target.host, agent: p.target.session, key: p.target.session })),
      ...news.map((p) => ({ host: p.start.agent as string, agent: null, key: p.key })),
    ];
    const tipNames = (
      <span className="ib-swto-tip" data-swarm-to-tip="">
        {all.map((s, i) => (
          <bdi key={i}>{s.name}</bdi>
        ))}
      </span>
    );
    const words = all.map((s) => s.words);
    const stack = (
      <SwarmToButton
        marks={marks}
        on={false}
        open={open}
        cap={SWARM_TO_MARKS_DESK}
        tip={tipNames}
        popup="listbox"
        onClick={() => {
          openedBy.current = stackRef.current;
          setOpen((was) => !was);
        }}
        buttonRef={(el) => {
          stackRef.current = el;
          // To's control while it names them all; a new session's To is its name field's arrow (StartName.tsx).
          if (input.first && input.to.ref) input.to.ref.current = el;
        }}
        attrs={{ 'data-compose-to': input.first?.session ?? 'several', 'data-compose-to-several': '' }}
        ariaLabel={`To: ${words.slice(0, -1).join(', ')} and ${words.at(-1)}. Change`}
      />
    );
    return who(
      input.first ? (
        stack
      ) : (
        <>
          {button}
          {stack}
        </>
      ),
    );
  };
  /** The list closed (Escape, Back or a press outside): focus back on what opened it (the `+` or the stack), as To's own list does. */
  const closeStack = () => {
    setOpen(false);
    const back = openedBy.current?.isConnected ? openedBy.current : stackRef.current;
    back?.focus();
  };
  const opensOn = input.first?.machineKey ?? input.starting?.machineKey ?? machines[0]?.key;
  const picker: ReactNode = input.phone ? (
    <PhoneToSheet
      open={open}
      host={input.host}
      groups={[]}
      selected={input.to.selected}
      start={input.to.launch}
      checked={checked}
      onPick={phonePick}
      onAdd={one ? flip : undefined}
      onAddStart={one ? undefined : flipNew}
      onStart={(start) => {
        setOpen(false);
        input.to.start(start);
      }}
      onClose={() => setOpen(false)}
      machines={one ? input.machines : machines}
      opensOn={opensOn}
      aside={badge}
    />
  ) : (
    open && <ToPicker groups={[]} selected={firstSession} checked={checked} home={input.home} phone={false} onPick={toggle} onAddStart={toggleNew} onClose={closeStack} machines={machines} opensOn={opensOn} />
  );
  /** What Send adds to the new thread. */
  const send = (): Pick<StartThreadInput, 'tags' | 'starts'> => {
    if (news.length > 0) needSwarmStarts(input.threadMachine);
    return {
      ...(picks.length > 0 ? { tags: swarmPickTags(picks, input.machines, input.threadMachine, input.selfId) } : {}),
      ...(news.length > 0 ? { starts: swarmNewStarts(news, input.machines.find((m) => m.machine === input.threadMachine)) } : {}),
    };
  };
  return { row, phoneTo, deskTo, picker, send, picks, several, on };
}
